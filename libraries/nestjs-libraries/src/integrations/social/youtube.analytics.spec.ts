// Synthetic series with days without views; the YouTube API and Redis are mocked.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ query: undefined as any }));

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials() {
          return undefined;
        }
      },
    },
    youtube: () => ({}),
    oauth2: () => ({}),
    youtubeAnalytics: () => ({
      reports: { query: (params: any) => h.query(params) },
    }),
  },
}));
vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: async (): Promise<null> => null, set: vi.fn() },
}));

import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  formatMetric,
  metricTotal,
  periodChange,
} from '../../../../../apps/frontend/src/components/platform-analytics/analytics.metric';

type Day = { day: string; views: number; duration: number; percent: number };

// two thirds of the days have no views: a plain mean of the days is way off
const current: Day[] = [
  { day: '2026-11-08', views: 0, duration: 0, percent: 0 },
  { day: '2026-11-09', views: 0, duration: 0, percent: 0 },
  { day: '2026-11-10', views: 900, duration: 20, percent: 80 },
  { day: '2026-11-11', views: 0, duration: 0, percent: 0 },
  { day: '2026-11-12', views: 0, duration: 0, percent: 0 },
  { day: '2026-11-13', views: 100, duration: 60, percent: 30 },
];
const earlier: Day[] = [
  { day: '2026-11-01', views: 300, duration: 10, percent: 40 },
  { day: '2026-11-02', views: 0, duration: 0, percent: 0 },
  { day: '2026-11-03', views: 100, duration: 30, percent: 60 },
];

const weighted = (days: Day[], key: 'duration' | 'percent') =>
  days.reduce((all, d) => all + d[key] * d.views, 0) /
  days.reduce((all, d) => all + d.views, 0);

const value = (d: Day, metric: string): number =>
  metric === 'views'
    ? d.views
    : metric === 'averageViewDuration'
    ? d.duration
    : metric === 'averageViewPercentage'
    ? d.percent
    : 1;

// the previous window ends before the current one starts
const youtubeApi = () =>
  vi.fn(async (params: any) => {
    const days = params.endDate < today ? earlier : current;
    const metrics: string[] = params.metrics.split(',');
    const daily = params.dimensions === 'day';
    return {
      data: {
        columnHeaders: [...(daily ? ['day'] : []), ...metrics].map((name) => ({
          name,
        })),
        rows: daily
          ? days.map((d) => [d.day, ...metrics.map((m) => value(d, m))])
          : [
              metrics.map((m) =>
                weighted(
                  days,
                  m === 'averageViewDuration' ? 'duration' : 'percent'
                )
              ),
            ],
      },
    };
  });

const today = new Date().toISOString().slice(0, 10);
const youtube = new YoutubeProvider();
const service: IntegrationService = Object.create(IntegrationService.prototype);
const byLabel = (list: any[], label: string) =>
  list.find((p) => p.label === label);

beforeEach(() => {
  h.query = youtubeApi();
});

describe('YouTube channel analytics', () => {
  it('asks for the period averages without the day dimension', async () => {
    const result = await youtube.analytics('id', 'token', 7);

    expect(h.query).toHaveBeenCalledTimes(2);
    const aggregate = h.query.mock.calls[1][0];
    expect(aggregate.dimensions).toBeUndefined();
    expect(aggregate.metrics).toBe('averageViewDuration,averageViewPercentage');
    expect(result.map((p) => p.label)).toEqual([
      'Views',
      'Estimated Minutes Watched',
      'Average View Duration',
      'Average View Percentage',
      'Subscribers Gained',
      'Subscribers Lost',
      'Likes',
      'Dislikes',
      'Comments',
      'Shares',
      'Videos Added To Playlists',
    ]);
  });

  it('shows the weighted average in the total and in the change', async () => {
    const result = service.withPeriodTotals(
      await youtube.analytics('id', 'token', 7),
      await youtube.analytics('id', 'token', 7, 7),
      7
    );
    const duration = byLabel(result, 'Average View Duration');
    const percent = byLabel(result, 'Average View Percentage');

    // 24 s and 75 %, the plain mean of the days would say 13.33 s and 18.33 %
    expect(metricTotal(duration)).toBe(24);
    expect(metricTotal(percent)).toBe(75);
    expect(duration.previous.total).toBe('15');
    expect(percent.previous.total).toBe('45');
    expect(periodChange(duration, metricTotal(duration))).toBeCloseTo(60);
    expect(periodChange(percent, metricTotal(percent))).toBeCloseTo(66.67, 1);
    expect(formatMetric(metricTotal(duration), duration)).toBe('0:24');
    expect(formatMetric(metricTotal(percent), percent)).toBe('75.00%');
  });

  it('sums the counters, over the same number of days in both periods', () => {
    const point = (total: string) => ({ total, date: today });
    const [views] = service.withPeriodTotals(
      [{ label: 'Views', percentageChange: 0, data: [point('1'), point('2')] }],
      [
        {
          label: 'Views',
          percentageChange: 0,
          data: [point('3'), point('4'), point('5')],
        },
      ],
      7
    );

    expect(views.total).toBe('3');
    expect(views.previous?.total).toBe('7');
  });

  it('asks for a token refresh on 401 and throws anything else', async () => {
    h.query = vi.fn(async () => {
      throw { response: { status: 401, data: {} } };
    });
    await expect(youtube.analytics('id', 'token', 7)).rejects.toBeInstanceOf(
      RefreshToken
    );

    h.query = vi.fn(async () => {
      throw new Error('quota');
    });
    await expect(youtube.analytics('id', 'token', 7)).rejects.toThrow('quota');
  });

  it('refreshes only once and logs when 401 persists', async () => {
    h.query = vi.fn(async () => {
      throw { response: { status: 401, data: {} } };
    });
    const refresh = vi.fn(async () => ({ accessToken: 'new' }));
    const target: any = Object.create(IntegrationService.prototype);
    Object.assign(target, {
      getIntegrationById: async () => ({
        id: 'channel',
        type: 'social',
        providerIdentifier: 'youtube',
        internalId: 'id',
        token: 'token',
        tokenExpiration: new Date(Date.now() + 60_000),
      }),
      _integrationManager: { getSocialIntegration: () => youtube },
      _refreshIntegrationService: { refresh },
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await target.checkAnalytics({ id: 'org' }, 'channel', '7')).toEqual(
      []
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
