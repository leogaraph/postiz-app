'use client';

import { FC, useMemo, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import ImageWithFallback from '@gitroom/react/helpers/image.with.fallback';

type Unit = 'number' | 'percent' | 'seconds';
type Metric = {
  label: string;
  total: number;
  change: number | null;
  unit?: Unit;
};
type Row = {
  id: string;
  name: string;
  picture: string;
  identifier: string;
  metrics: Metric[];
};

export const formatMetric = (v: number, unit?: string) => {
  if (unit === 'percent') return v.toFixed(1) + '%';
  if (unit === 'seconds') {
    const s = Math.round(v);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  return new Intl.NumberFormat().format(Math.round(v));
};

const platforms = [
  { key: 'all', label: 'Todos' },
  { key: 'youtube', label: 'YouTube' },
  { key: 'instagram', label: 'Instagram' },
];

export const OverviewAnalytics: FC<{
  date: number;
  onOpen: (id: string) => void;
}> = ({ date, onOpen }) => {
  const fetch = useFetch();
  const [platform, setPlatform] = useState('all');
  const [sort, setSort] = useState<{ label: string; desc: boolean } | null>(
    null
  );

  const { data, isLoading } = useSWR<Row[]>(
    `/analytics-overview-${date}`,
    async () => (await fetch(`/analytics/overview?date=${date}`)).json(),
    { revalidateOnFocus: false, revalidateIfStale: false }
  );

  // columns = union of labels in first-seen order: new provider metrics appear by themselves
  const columns = useMemo(() => {
    const seen = new Map<string, Unit | undefined>();
    (data || []).forEach((r) =>
      r.metrics.forEach((m) => seen.has(m.label) || seen.set(m.label, m.unit))
    );
    return [...seen.entries()].map(([label, unit]) => ({ label, unit }));
  }, [data]);

  const rows = useMemo(() => {
    const list = (data || []).filter(
      (r) => platform === 'all' || r.identifier.startsWith(platform)
    );
    if (!sort) return list;
    const val = (r: Row) =>
      r.metrics.find((m) => m.label === sort.label)?.total ?? -Infinity;
    return [...list].sort((a, b) =>
      sort.desc ? val(b) - val(a) : val(a) - val(b)
    );
  }, [data, platform, sort]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-[48px]">
        <LoadingComponent />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-[12px]">
      <div className="flex gap-[8px]">
        {platforms.map((p) => (
          <button
            key={p.key}
            onClick={() => setPlatform(p.key)}
            className={clsx(
              'px-[14px] py-[6px] rounded-[8px] text-[14px] border border-newTableBorder',
              platform === p.key ? 'bg-[#612bd3] text-white' : 'opacity-70'
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="overflow-auto border border-newTableBorder rounded-[12px]">
        <table className="w-full text-[14px] whitespace-nowrap">
          <thead className="bg-newTableHeader">
            <tr>
              <th className="text-start p-[10px] sticky start-0 bg-newTableHeader">
                Canal
              </th>
              {columns.map((c) => (
                <th
                  key={c.label}
                  onClick={() =>
                    setSort({
                      label: c.label,
                      desc: sort?.label === c.label ? !sort.desc : true,
                    })
                  }
                  className="text-end p-[10px] cursor-pointer select-none"
                >
                  {c.label}
                  {sort?.label === c.label && (sort.desc ? ' ↓' : ' ↑')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                onClick={() => onOpen(r.id)}
                className="border-t border-newTableBorder hover:bg-boxHover cursor-pointer"
              >
                <td className="p-[10px] sticky start-0 bg-newBgColorInner">
                  <div className="flex items-center gap-[8px]">
                    <ImageWithFallback
                      fallbackSrc={`/icons/platforms/${r.identifier}.png`}
                      src={r.picture}
                      className="rounded-[8px]"
                      alt={r.identifier}
                      width={28}
                      height={28}
                    />
                    {r.name}
                  </div>
                </td>
                {columns.map((c) => {
                  const m = r.metrics.find((x) => x.label === c.label);
                  return (
                    <td key={c.label} className="p-[10px] text-end">
                      {m ? formatMetric(m.total, m.unit) : '—'}
                      {m?.change != null && Math.abs(m.change) >= 0.1 && (
                        <span
                          className={clsx(
                            'ms-[6px] text-[12px]',
                            m.change > 0 ? 'text-[#32d583]' : 'text-[#f97066]'
                          )}
                          title="2ª metade do período vs 1ª metade"
                        >
                          {m.change > 0 ? '▲' : '▼'}
                          {Math.abs(m.change).toFixed(0)}%
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="p-[24px] text-center opacity-70">
            Nenhum canal com analytics.
          </div>
        )}
      </div>
    </div>
  );
};
