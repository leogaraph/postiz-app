// The YouTube APIs and Redis are mocked, the CSVs are samples.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  jobs: [] as any[],
  reports: [] as any[],
  create: undefined as any,
  listJobs: undefined as any,
  request: undefined as any,
  store: new Map<string, string>(),
  cached: [] as string[],
}));

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials() {
          return undefined;
        }
        request(params: any) {
          return h.request(params);
        }
      },
    },
    youtube: () => ({
      videos: {
        list: async () => ({
          data: {
            items: [
              {
                statistics: { viewCount: '900' },
                snippet: { publishedAt: '2026-11-10T03:00:00Z' },
              },
            ],
          },
        }),
      },
    }),
    oauth2: () => ({}),
    youtubeAnalytics: () => ({
      reports: { query: async () => ({ data: {} }) },
    }),
    youtubereporting: () => ({
      jobs: {
        list: (params: any) => h.listJobs(params),
        create: (params: any) => h.create(params),
        reports: {
          // two pages
          list: async ({ pageToken }: any) => ({
            data: pageToken
              ? { reports: h.reports.slice(1) }
              : { reports: h.reports.slice(0, 1), nextPageToken: 'next' },
          }),
        },
      },
    }),
  },
}));
vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) => h.store.get(key) || null,
    set: async (key: string, value: string) => {
      h.cached.push(key);
      h.store.set(key, value);
    },
  },
}));

import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';

const header =
  'date,channel_id,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr';
const csv = (...rows: [string, string, string][]) =>
  [header, ...rows.map((r) => `20261201,channel,${r.join(',')}`)].join('\n') +
  '\n';
const report = (id: string, day: string, created = '2026-12-04T00:00:00Z') => ({
  id,
  startTime: `2026-12-${day}T08:00:00Z`,
  createTime: created,
  downloadUrl: `https://example.test/${id}`,
});
const files: Record<string, string> = {
  // 1000 impressions at 2% and 100 at 20%: 3.64% weighted, 11% as a mean
  first: csv(['video', '1000', '0.02'], ['other', '5', '0.4']),
  old: csv(['video', '999999', '0.9']),
  second: csv(['video', '100', '0.2']),
};

const youtube = new YoutubeProvider();
const refresh = vi.fn(async () => ({ accessToken: 'new' }));
const posts: any = Object.create(PostsService.prototype);
Object.assign(posts, {
  _postRepository: {
    getPostById: async () => ({
      id: 'post',
      releaseId: 'video',
      settings: '{}',
      integration: {
        internalId: 'channel',
        providerIdentifier: 'youtube',
        token: 'token',
        tokenExpiration: new Date(Date.now() + 60_000),
      },
    }),
    getPublishedPostsByIntegration: async () => [
      { id: 'post', content: '', image: '[]' },
    ],
  },
  _integrationManager: { getSocialIntegration: () => youtube },
  _integrationService: Object.assign(
    Object.create(IntegrationService.prototype),
    { getIntegrationById: async () => ({ providerIdentifier: 'youtube' }) }
  ),
  _refreshIntegrationService: { refresh },
});
const load = () => posts.checkPostAnalytics('org', 'post', 7);
const reach = (list: any[]) =>
  ['Thumbnail Impressions', 'Thumbnail CTR'].map((label) =>
    list.find((p) => p.label === label)
  );
const modalCached = () => h.cached.some((k) => k.startsWith('integration:'));
const failure = (status: number) =>
  Object.assign(new Error(`denied https://example.test/x`), {
    response: { status, data: {} },
    config: { headers: { Authorization: 'Bearer secret-value' } },
  });
let log: any;

beforeEach(() => {
  h.jobs = [{ id: 'job', reportTypeId: 'channel_reach_basic_a1' }];
  h.reports = [
    report('second', '03'),
    report('old', '01', '2026-12-02T00:00:00Z'),
    report('first', '01'),
  ];
  h.listJobs = vi.fn(async () => ({ data: { jobs: h.jobs } }));
  h.create = vi.fn(async ({ requestBody }: any) => {
    const job = { id: 'job', ...requestBody };
    h.jobs.push(job);
    return { data: job };
  });
  h.request = vi.fn(async ({ url }: any) => ({
    data: files[url.split('/').pop()],
  }));
  h.store.clear();
  h.cached = [];
  refresh.mockClear();
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  log.mockClear();
});

describe('YouTube thumbnail reach', () => {
  it('sums impressions, weighs the CTR and shows the days covered', async () => {
    const [impressions, ctr] = reach(await load());

    expect(impressions).toMatchObject({
      total: '1100',
      coverage: { from: '2026-12-01', to: '2026-12-03' },
    });
    expect(Number(ctr.total)).toBeCloseTo(40 / 1100, 10);
    expect(ctr.ratio).toBe(true);
    // the re-issued day replaced the old report
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(modalCached()).toBe(true);
  });

  it('downloads each report only once', async () => {
    await load();
    h.store.delete('integration:org:post:7');
    await load();

    expect(h.request).toHaveBeenCalledTimes(2);
  });

  it('creates the job once', async () => {
    h.jobs = [{ id: 'x', reportTypeId: 'channel_basic_a2' }];
    await load();
    h.store.clear();
    await load();

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0][0].requestBody.reportTypeId).toBe(
      'channel_reach_basic_a1'
    );
  });

  it('takes the existing job on a 409', async () => {
    h.jobs = [];
    h.create = vi.fn(async () => {
      h.jobs.push({ id: 'job', reportTypeId: 'channel_reach_basic_a1' });
      throw failure(409);
    });

    expect(reach(await load())[0].total).toBe('1100');
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no-reports', () => (h.reports = [])],
    ['no-data', () => (h.request = async () => ({ data: header + '\n' }))],
  ])('says %s instead of zero', async (reason, arrange) => {
    arrange();

    for (const metric of reach(await load())) {
      expect(metric).toMatchObject({ unavailable: reason, data: [] });
      expect(metric.total).toBeUndefined();
    }
    expect(modalCached()).toBe(true);
  });

  it('shows no CTR for zero impressions', async () => {
    h.request = async () => ({ data: csv(['video', '0', '']) });
    const [impressions, ctr] = reach(await load());

    expect(impressions.total).toBe('0');
    expect(ctr.unavailable).toBe('no-data');
  });

  const broken: [string, () => unknown][] = [
    ['a 403', () => (h.listJobs = async () => Promise.reject(failure(403)))],
    [
      'one failed download',
      () =>
        (h.request = async ({ url }: any) => {
          if (url.endsWith('second')) {
            throw failure(500);
          }
          return { data: files.first };
        }),
    ],
    [
      'a CTR above 1',
      () => (h.request = async () => ({ data: csv(['video', '10', '4.5']) })),
    ],
    [
      'a missing column',
      () => (h.request = async () => ({ data: 'date,video_id\n1,video\n' })),
    ],
    [
      'a truncated row',
      () => (h.request = async () => ({ data: header + '\n1,channel,video' })),
    ],
    ['an empty file', () => (h.request = async () => ({ data: '' }))],
  ];

  it.each(broken)(
    'keeps the statistics and caches nothing on %s',
    async (_, arrange) => {
      arrange();
      const result = await load();

      expect(result[0].label).toBe('Views');
      for (const metric of reach(result)) {
        expect(metric).toMatchObject({ unavailable: 'error', data: [] });
        expect(metric.total).toBeUndefined();
      }
      expect(modalCached()).toBe(false);
      expect(refresh).not.toHaveBeenCalled();
      const logged = JSON.stringify(log.mock.calls);
      expect(logged).toContain('YouTube reach report failed');
      expect(logged).not.toContain('secret-value');
      expect(logged).not.toContain('https://');
    }
  );

  it('refreshes the token on a 401 download', async () => {
    const download = h.request;
    h.request = vi.fn(async (params: any) => {
      if (!refresh.mock.calls.length) {
        throw failure(401);
      }
      return download(params);
    });

    expect(reach(await load())[0].total).toBe('1100');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('stays out of the top posts, which cannot show the days covered', async () => {
    const [post] = await posts.getChannelPostsAnalytics('org', 'channel', 7);

    expect(post.analytics.map((m: any) => m.label)).toEqual(['Views']);
  });
});
