// Real Instagram provider + real post workflows; only fetch, the Temporal
// workflow runtime and the activities are mocked. No call ever reaches Meta.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ActivityFailure,
  defaultFailureConverter,
  defaultPayloadConverter,
  TimeoutFailure,
  TimeoutType,
} from '@temporalio/common';

const h = vi.hoisted(() => ({ activities: {} as any, sleeps: [] as any[] }));

vi.mock('@temporalio/workflow', async () => {
  const common = await import('@temporalio/common');
  return {
    ActivityFailure: common.ActivityFailure,
    ApplicationFailure: common.ApplicationFailure,
    // the workflows destructure at import time: resolve the mock per call
    proxyActivities: () =>
      new Proxy(
        {},
        {
          get:
            (_, name: string) =>
            (...args: any[]) =>
              h.activities[name](...args),
        }
      ),
    sleep: async (value: any) => void h.sleeps.push(value),
    defineSignal: () => ({}),
    setHandler: () => undefined,
    startChild: async () => undefined,
  };
});
vi.mock('@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher', () => ({
  getSsrfSafeDispatcher: (): undefined => undefined,
  getSsrfSafeAxios: (): undefined => undefined,
}));

import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { postWorkflowV112 } from './post.workflow.v1.1.2';
import { postWorkflowV113 } from './post.workflow.v1.1.3';

const provider = new InstagramStandaloneProvider();
const TOKEN = 'SECRET-TOKEN';
const integration: any = {
  id: 'int',
  internalId: 'ig',
  token: TOKEN,
  profile: 'p',
  name: 'n',
  organizationId: 'org',
  providerIdentifier: 'instagram-standalone',
};

const graphError = (subcode: number, message = 'Unsupported request') => ({
  status: 400,
  body: { error: { message, code: 100, error_subcode: subcode } },
});
const ok = (body: any) => ({ status: 200, body });

// what Temporal does to an activity error before the workflow sees it
const asActivityFailure = (err: any) => {
  const cause = defaultFailureConverter.failureToError(
    defaultFailureConverter.errorToFailure(err, defaultPayloadConverter),
    defaultPayloadConverter
  );
  return new ActivityFailure(
    'failed',
    'a',
    '1',
    'MAXIMUM_ATTEMPTS_REACHED',
    'w',
    cause
  );
};

const activity =
  (fn: (...args: any[]) => Promise<any>) =>
  async (...args: any[]) => {
    try {
      return await fn(...args);
    } catch (err) {
      throw asActivityFailure(err);
    }
  };

let calls: string[] = [];
let stored: string[] = [];
let logs: string[] = [];

const graph = (route: (kind: string) => { status: number; body: any }) =>
  vi.stubGlobal('fetch', async (url: string, options: any = {}) => {
    const kind = url.includes('/media_publish')
      ? 'media_publish'
      : url.includes('media_type=CAROUSEL')
      ? 'create_carousel'
      : options.method === 'POST'
      ? 'create_child'
      : url.includes('/carousel?')
      ? 'carousel_status'
      : url.includes('fields=permalink')
      ? 'permalink'
      : 'child_status';
    calls.push(kind);
    const { status, body } = route(kind);
    return new Response(JSON.stringify(body), { status });
  });

const count = (kind: string) => calls.filter((c) => c === kind).length;

const run = async (
  workflow: typeof postWorkflowV113,
  postType: 'single' | 'carousel',
  overrides: any = {}
) => {
  calls = [];
  stored = [];
  h.sleeps.length = 0;
  const post = {
    id: 'post',
    state: 'QUEUE',
    organizationId: 'org',
    settings: '{}',
    integration: { ...integration },
  };
  Object.assign(h.activities, {
    getPost: async () => post,
    getPostsList: async () => [post],
    postSocialPending: async () => [
      {
        id: 'post',
        status: 'pending',
        pendingData: {
          type: 'graph.instagram.com',
          postType,
          containers: postType === 'single' ? ['c1'] : ['c1', 'c2'],
        },
      },
    ],
    checkPostStatus: activity((i, data) =>
      provider.checkPostStatus(i.token, data, i)
    ),
    finalizePost: activity((i, data) =>
      provider.finalizePost(i.token, data, i)
    ),
    refreshTokenWithCause: vi.fn(async () => ({ accessToken: TOKEN })),
    changeState: async (_: string, __: string, err: any) =>
      void stored.push(typeof err === 'string' ? err : JSON.stringify(err)),
    inAppNotification: async () => undefined,
    updatePost: async () => undefined,
    sendWebhooks: async () => undefined,
    internalPlugs: async (): Promise<any[]> => [],
    globalPlugs: async (): Promise<any[]> => [],
    ...overrides,
  });
  await workflow({
    taskQueue: 'instagram',
    postId: 'post',
    organizationId: 'org',
    postNow: true,
  });
};

beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation(
    (...args) => void logs.push(args.join(' '))
  );
});

// status/mutation answers up to the step under test succeed, the step fails
const failingAt = (step: string) => (kind: string) =>
  kind === step
    ? graphError(33)
    : kind.endsWith('status')
    ? ok({ status_code: 'FINISHED' })
    : ok({ id: 'carousel' });

describe.each([
  ['child_status', 'single'],
  ['create_carousel', 'carousel'],
  ['carousel_status', 'carousel'],
  ['media_publish', 'single'],
  ['media_publish', 'carousel'],
] as const)('%s always answers subcode 33 (%s)', (step, postType) => {
  it('waits between a limited number of retries and keeps the error', async () => {
    graph(failingAt(step));
    await run(postWorkflowV112, postType);
    const publishedBefore = count('media_publish');
    const callsBefore = count(step);

    await run(postWorkflowV113, postType);

    expect(count(step)).toBe(4);
    expect(callsBefore).toBeGreaterThan(4);
    expect(count('media_publish')).toBeLessThanOrEqual(publishedBefore);
    expect(
      h.sleeps.filter((s) => s === '20 seconds').length
    ).toBeGreaterThanOrEqual(3);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toContain('\\"error_subcode\\":33');
    expect(stored[0]).toContain(`"step":"${step}"`);
    expect(stored[0]).toContain('"httpStatus":400');
    expect(stored[0]).not.toContain(TOKEN);

    const line = logs.find((l) => l.startsWith(`[instagram] ${step} failed`));
    expect(line).toContain('"httpStatus":400,"code":100,"error_subcode":33');
    expect(logs.join('\n')).not.toContain(TOKEN);
  });
});

describe('unchanged behaviour', () => {
  it('a revoked token still goes straight to re-authentication', async () => {
    graph(() => ({ status: 400, body: { error: 'REVOKED_ACCESS_TOKEN' } }));
    const refresh = vi.fn(async () => false);
    await run(postWorkflowV113, 'single', { refreshTokenWithCause: refresh });

    expect(refresh).toHaveBeenCalledTimes(1);
    expect((refresh.mock.calls[0] as any[])[1]).toContain('re-authenticate');
    expect(count('child_status')).toBe(1);
    expect(count('media_publish')).toBe(0);
    expect(h.sleeps).toEqual([]);
  });

  it('a never-started finalize is not counted as a token refresh', async () => {
    graph(failingAt('none'));
    let attempts = 0;
    await run(postWorkflowV113, 'single', {
      finalizePost: async () => {
        if (++attempts <= 6) {
          throw new ActivityFailure(
            'failed',
            'a',
            '1',
            'TIMEOUT',
            'w',
            new TimeoutFailure('t', undefined, TimeoutType.HEARTBEAT)
          );
        }
        return { status: 'completed', postId: 'm', releaseURL: 'u' };
      },
    });

    expect(attempts).toBe(7);
    expect(stored).toEqual([]);
    expect(h.sleeps).toEqual([]);
  });

  it('a healthy post publishes once', async () => {
    graph(failingAt('none'));
    await run(postWorkflowV113, 'carousel');

    expect(count('media_publish')).toBe(1);
    expect(stored).toEqual([]);
  });

  it('a failed child creation names the step', async () => {
    graph(() => graphError(33));
    const err: any = await provider
      .postPending(
        'ig',
        TOKEN,
        [
          {
            id: 'post',
            message: 'm',
            settings: {} as any,
            media: [{ path: 'https://x/a.jpg' } as any],
          },
        ],
        integration
      )
      .catch((e) => e);

    expect(err.type).toBe('refresh_token');
    expect(err.details[0].step).toBe('create_child');
    expect(logs.join('\n')).not.toContain(TOKEN);
  });
});
