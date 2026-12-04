import { FC, useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { uniq } from 'lodash';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import ImageWithFallback from '@gitroom/react/helpers/image.with.fallback';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import {
  AnalyticsMetric,
  formatMetric,
  metricTotal,
  periodChange,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface Channel {
  id: string;
  name: string;
  picture: string;
  identifier: string;
  disabled?: boolean;
  refreshNeeded?: boolean;
  inBetweenSteps?: boolean;
  analyticsDays: number[];
}

// the same endpoint as the channel page, once per channel
const useOverview = (channels: Channel[], date: number) => {
  const fetch = useFetch();
  const ids = channels.map((channel) => channel.id).join(',');
  const load = useCallback(
    () =>
      Promise.all(
        channels.map(async (channel) => {
          let metrics: AnalyticsMetric[] = [];
          try {
            const data = await (
              await fetch(`/analytics/${channel.id}?date=${date}`)
            ).json();
            metrics = Array.isArray(data) ? data : [];
          } catch (e) {
            // one failing channel must not hide the others
          }
          return { channel, metrics };
        })
      ),
    [channels, date]
  );

  return useSWR(`analytics-overview-${date}-${ids}`, load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
  });
};

// One row per channel, one column per metric, the period totals side by side
export const OverviewAnalytics: FC<{
  integrations: Channel[];
  date: number;
  onOpen: (id: string) => void;
}> = ({ integrations, date, onOpen }) => {
  const t = useT();
  const channels = useMemo(
    () =>
      integrations.filter(
        (channel) =>
          !channel.disabled &&
          !channel.refreshNeeded &&
          !channel.inBetweenSteps &&
          channel.analyticsDays.includes(date)
      ),
    [integrations, date]
  );
  const { data, isLoading } = useOverview(channels, date);
  const [sort, setSort] = useState<{ label: string; desc: boolean }>();

  // the union of the labels, so a metric a provider adds shows up by itself
  const columns = useMemo(
    () =>
      uniq(
        (data || []).flatMap((row) => row.metrics.map((metric) => metric.label))
      ),
    [data]
  );

  const rows = useMemo(() => {
    if (!sort) {
      return data || [];
    }
    const value = (row: { metrics: AnalyticsMetric[] }) => {
      const metric = row.metrics.find((p) => p.label === sort.label);
      return metric ? metricTotal(metric) : -Infinity;
    };
    return [...(data || [])].sort((a, b) =>
      sort.desc ? value(b) - value(a) : value(a) - value(b)
    );
  }, [data, sort]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-[48px]">
        <LoadingComponent />
      </div>
    );
  }

  return (
    <div className="overflow-auto bg-newTableHeader border border-newTableBorder rounded-[12px]">
      <table className="w-full text-[14px] whitespace-nowrap">
        <thead>
          <tr className="text-[12px] uppercase text-textItemBlur">
            <th className="text-start p-[12px] sticky start-0 bg-newTableHeader">
              {t('analytics_overview_channel', 'Channel')}
            </th>
            {columns.map((label) => (
              <th key={label} className="text-end p-[12px]">
                <button
                  type="button"
                  className="uppercase font-[600]"
                  onClick={() =>
                    setSort({
                      label,
                      desc: sort?.label === label ? !sort.desc : true,
                    })
                  }
                >
                  {label}
                  {sort?.label === label && (sort.desc ? ' ↓' : ' ↑')}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ channel, metrics }) => (
            <tr
              key={channel.id}
              onClick={() => onOpen(channel.id)}
              className="border-t border-newTableBorder hover:bg-boxHover cursor-pointer"
            >
              <td className="p-[12px] sticky start-0 bg-newTableHeader">
                <div className="flex items-center gap-[8px]">
                  <ImageWithFallback
                    fallbackSrc={`/icons/platforms/${channel.identifier}.png`}
                    src={channel.picture}
                    className="rounded-[8px]"
                    alt={channel.identifier}
                    width={28}
                    height={28}
                  />
                  {channel.name}
                </div>
              </td>
              {columns.map((label) => {
                const metric = metrics.find((p) => p.label === label);
                if (!metric) {
                  return (
                    <td key={label} className="p-[12px] text-end">
                      -
                    </td>
                  );
                }
                const value = metricTotal(metric);
                const change = periodChange(metric, value);
                return (
                  <td key={label} className="p-[12px] text-end tabular-nums">
                    <span title={formatMetric(value, metric, false)}>
                      {formatMetric(value, metric)}
                    </span>
                    {change !== undefined && (
                      <span
                        className={clsx(
                          'ms-[6px] text-[12px]',
                          change >= 0 ? 'text-[#32d583]' : 'text-[#f97066]'
                        )}
                      >
                        {change >= 0 ? '▲' : '▼'}{' '}
                        {Math.abs(change) >= 1000
                          ? '>999'
                          : Math.abs(change).toFixed(1)}
                        %
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
