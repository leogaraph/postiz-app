// The YouTube APIs and Redis are mocked.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  query: undefined as any,
  cache: undefined as any,
}));

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials() {
          return undefined;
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
      reports: { query: (params: any) => h.query(params) },
    }),
    // a channel whose reach job has no report yet
    youtubereporting: () => ({
      jobs: {
        list: async () => ({
          data: {
            jobs: [{ id: 'job', reportTypeId: 'channel_reach_basic_a1' }],
          },
        }),
        reports: { list: async () => ({ data: {} }) },
      },
    }),
  },
}));
vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (): Promise<null> => null,
    set: (...args: any[]) => h.cache(...args),
  },
}));

import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';

const report = (names: string[], rows: any[][]) => ({
  data: { columnHeaders: names.map((name) => ({ name })), rows },
});
const averages = ['averageViewDuration', 'averageViewPercentage'];
const curve = [
  'elapsedVideoTimeRatio',
  'audienceWatchRatio',
  'relativeRetentionPerformance',
];

const withData = async (params: any) =>
  params.dimensions
    ? report(curve, [
        [0.01, 1.2, 0.5],
        [0.5, 0.6, 0.4],
        [1, 0.2, 0.3],
      ])
    : report(averages, [[27, 47.82]]);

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
        internalId: 'id',
        providerIdentifier: 'youtube',
        token: 'token',
        tokenExpiration: new Date(Date.now() + 60_000),
      },
    }),
  },
  _integrationManager: { getSocialIntegration: () => youtube },
  _integrationService: Object.create(IntegrationService.prototype),
  _refreshIntegrationService: { refresh },
});
const load = () => posts.checkPostAnalytics('org', 'post', 7);
const byLabel = (list: any[], label: string) =>
  list.find((p) => p.label === label);

beforeEach(() => {
  h.query = vi.fn(withData);
  h.cache = vi.fn();
  refresh.mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('YouTube video retention', () => {
  it('shows the averages and the retention curve of one video', async () => {
    const result = await load();

    for (const [params] of h.query.mock.calls) {
      expect(params.filters).toBe('video==video');
      expect(params.startDate).toBe('2026-11-09');
    }
    expect(h.query.mock.calls[1][0]).toMatchObject({
      dimensions: 'elapsedVideoTimeRatio',
      metrics: 'audienceWatchRatio,relativeRetentionPerformance',
    });
    expect(byLabel(result, 'Average View Duration')).toMatchObject({
      total: '27',
      unit: 'seconds',
    });
    expect(byLabel(result, 'Average View Percentage').total).toBe('47.82');
    expect(byLabel(result, 'Audience Retention')).toMatchObject({
      curve: true,
      notDaily: true,
      data: [
        { date: '0.01', total: '1.2' },
        { date: '0.5', total: '0.6' },
        { date: '1', total: '0.2' },
      ],
    });
    expect(byLabel(result, 'Relative Retention').data).toHaveLength(3);
    expect(h.cache).toHaveBeenCalledTimes(1);
  });

  it('keeps only the statistics of a video without retention data', async () => {
    h.query = vi.fn(async (params: any) =>
      report(params.dimensions ? curve : averages, [])
    );

    expect((await load()).map((p: any) => p.label)).toEqual([
      'Views',
      'Thumbnail Impressions',
      'Thumbnail CTR',
    ]);
  });

  it('refreshes the token on 401 and loads again', async () => {
    h.query = vi.fn(async (params: any) => {
      if (!refresh.mock.calls.length) {
        throw { response: { status: 401, data: {} } };
      }
      return withData(params);
    });

    expect(byLabel(await load(), 'Audience Retention')).toBeDefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('never caches an API error', async () => {
    h.query = vi.fn(async () => {
      throw new Error('quota');
    });

    expect(await load()).toEqual([]);
    expect(h.cache).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
