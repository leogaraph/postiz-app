'use client';

import { FC, useEffect, useMemo, useRef } from 'react';
import DrawChart from 'chart.js/auto';
import dayjs from 'dayjs';
import useCookie from 'react-use-cookie';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  AnalyticsMetric,
  formatMetric,
  metricTotal,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

// The one large chart of the analytics page: the selected metric day by day,
// with its axes, its average and its peak
export const AnalyticsChart: FC<{
  metric: AnalyticsMetric;
  className?: string;
}> = ({ metric, className }) => {
  const t = useT();
  const [mode] = useCookie('mode', 'dark');
  const ref = useRef<HTMLCanvasElement>(null);

  const points = useMemo(
    () =>
      (metric.data || []).map((point) => ({
        date: point.date,
        value: Number(point.total) || 0,
      })),
    [metric]
  );

  // for a metric that is itself an average, the line is the period value: the
  // mean of the daily points would weigh a day without views like any other
  const average = useMemo(() => {
    if (metric.average && !metric.ratio) {
      return metricTotal(metric);
    }
    return points.length
      ? points.reduce((all, point) => all + point.value, 0) / points.length
      : 0;
  }, [points, metric]);

  // a point of a curve is a position in the video, of a series a day
  const when = (date: string, format: string) =>
    metric.curve
      ? `${Math.round(Number(date) * 100)}%`
      : dayjs(date).format(format);

  const peak = useMemo(
    () =>
      points.reduce(
        (best, point) => (!best || point.value > best.value ? point : best),
        undefined as undefined | { date: string; value: number }
      ),
    [points]
  );

  useEffect(() => {
    if (!ref.current) {
      return;
    }

    const dark = mode === 'dark';
    const text = dark ? '#999999' : '#777b7f';
    const grid = dark ? '#2b2b2b' : '#e7e9eb';

    const chart = new DrawChart(ref.current, {
      type: 'line',
      data: {
        labels: points.map((point) => point.date),
        datasets: [
          {
            label: metric.label,
            data: points.map((point) => point.value),
            borderColor: '#612bd3',
            borderWidth: 2,
            // the fill fades over the chart area, known once the chart is laid out
            backgroundColor(context) {
              const { ctx, chartArea } = context.chart;
              if (!chartArea) {
                return 'transparent';
              }
              const gradient = ctx.createLinearGradient(
                0,
                chartArea.top,
                0,
                chartArea.bottom
              );
              gradient.addColorStop(0, 'rgba(97, 43, 211, 0.15)');
              gradient.addColorStop(1, 'rgba(97, 43, 211, 0)');
              return gradient;
            },
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 4,
            pointHoverBackgroundColor: '#612bd3',
            pointHoverBorderColor: dark ? '#1e1d1d' : '#ffffff',
            pointHoverBorderWidth: 2,
          },
          ...(metric.curve
            ? []
            : [
                {
                  label: t('analytics_average', 'Average'),
                  data: points.map(() => average),
                  borderColor: text,
                  borderWidth: 1,
                  borderDash: [4, 4],
                  pointRadius: 0,
                  pointHoverRadius: 0,
                  fill: false,
                },
              ]),
        ],
      },
      options: {
        maintainAspectRatio: false,
        responsive: true,
        animation: false,
        interaction: {
          mode: 'index',
          intersect: false,
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: text,
              maxTicksLimit: 7,
              maxRotation: 0,
              callback(value) {
                return when(points[Number(value)]?.date, 'MMM D');
              },
            },
          },
          y: {
            beginAtZero: true,
            grid: { color: grid },
            border: { display: false },
            ticks: {
              color: text,
              maxTicksLimit: 5,
              callback(value) {
                return formatMetric(Number(value), metric);
              },
            },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: dark ? '#1e1d1d' : '#ffffff',
            titleColor: dark ? '#ffffff' : '#000000',
            bodyColor: dark ? '#9c9c9c' : '#777b7f',
            borderColor: grid,
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            displayColors: false,
            callbacks: {
              title(items) {
                return when(
                  points[items[0]?.dataIndex]?.date,
                  'ddd, MMM D, YYYY'
                );
              },
              label(item) {
                return `${item.dataset.label}: ${formatMetric(
                  Number(item.raw),
                  metric,
                  false
                )}`;
              },
            },
          },
        },
      },
    });

    return () => chart.destroy();
  }, [points, average, metric, mode]);

  return (
    <div className="flex flex-col gap-[12px]">
      <div className="flex items-center justify-between gap-[12px] text-[13px]">
        <div className="font-[600] text-[15px]">{metric.label}</div>
        {peak && (
          <div className="text-textItemBlur">
            {t('analytics_peak', 'Peak {{value}} on {{date}}', {
              value: formatMetric(peak.value, metric),
              date: when(peak.date, 'MMM D'),
            })}
          </div>
        )}
      </div>
      <div className={className || 'h-[320px] mobile:h-[220px]'}>
        <canvas ref={ref} />
      </div>
    </div>
  );
};
