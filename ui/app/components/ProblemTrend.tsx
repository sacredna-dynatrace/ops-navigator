import React, { useMemo } from "react";
import { ChartSeriesAction, XYChart, type BarDatapoint, type XYChartBarSeriesActionItem, type XYChartSelectedDomains } from "@dynatrace/strato-components/charts";
import { Button } from "@dynatrace/strato-components/buttons";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { FilterIcon } from "@dynatrace/strato-icons";

/** A time range in epoch milliseconds, end excluded. */
export type TimeRange = { from: number; to: number };

type TrendProblem = { start: string; active: boolean };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Bucket sizes to pick from: the smallest that keeps the chart at 100 bars or fewer. */
const STEPS = [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR];
const MAX_BARS = 100;

const SERIES = {
  open: { name: "진행 중", color: Colors.Charts.Status.Critical.Default },
  closed: { name: "종료", color: Colors.Border.Neutral.DefaultActive },
} as const;

const stepFor = (span: number) => STEPS.find((step) => span / step <= MAX_BARS) ?? STEPS[STEPS.length - 1];

/**
 * Bucket starts line up with the clock in the viewer's time zone - 02:15, 02:30, and midnight for
 * day buckets - not with the epoch, which would put day buckets at 09:00 in Korea.
 */
const bucketStart = (time: number, step: number) => {
  const offset = new Date(time).getTimezoneOffset() * MINUTE;
  return Math.floor((time - offset) / step) * step + offset;
};

const toTime = (value: unknown) => (value instanceof Date ? value.getTime() : typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN);

/** The bar's range, from a tooltip action: a stacked bar can hand over its whole stack. */
const rangeOfAction = (item: XYChartBarSeriesActionItem): TimeRange | null => {
  const point = item.datapoint ?? item.datapoints?.[0];
  const from = toTime(point?.x0);
  const to = toTime(point?.x1);
  return Number.isFinite(from) && Number.isFinite(to) ? { from, to } : null;
};

export const formatRange = (range: TimeRange) => {
  const sameDay = new Date(range.from).toDateString() === new Date(range.to - 1).toDateString();
  const time = (value: number, withDate: boolean) => new Date(value).toLocaleString(undefined, withDate ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });
  return `${time(range.from, true)} – ${time(range.to, !sameDay)}`;
};

/**
 * Problems started per time bucket over the page's timeframe, open and closed stacked. Counted from
 * the problems the list already holds - no query of its own, so the chart and the list always agree.
 * A bar's tooltip action, or a range dragged across the chart, narrows the list to that time.
 */
export const ProblemTrend = ({ problems, timeframe, range, onRange, isLoading }: {
  problems: TrendProblem[];
  timeframe: TimeRange;
  range: TimeRange | null;
  onRange: (range: TimeRange | null) => void;
  isLoading: boolean;
}) => {
  const step = stepFor(timeframe.to - timeframe.from);
  const data = useMemo(() => {
    const counts = new Map<string, number>();
    for (const problem of problems) {
      const start = Date.parse(problem.start);
      if (!Number.isFinite(start)) continue;
      const key = `${bucketStart(start, step)}|${problem.active ? "open" : "closed"}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const points: BarDatapoint[] = [];
    for (const [key, count] of counts) {
      const [from, series] = key.split("|") as [string, keyof typeof SERIES];
      points.push({ x0: new Date(Number(from)), x1: new Date(Number(from) + step), y1: count, seriesId: series, name: SERIES[series].name });
    }
    return points;
  }, [problems, step]);

  // One array per range: a new one on every render would move the chart back each time.
  const zoom = useMemo<[Date, Date]>(() => (range ? [new Date(range.from), new Date(range.to)] : [new Date(timeframe.from), new Date(timeframe.to)]), [range?.from, range?.to, timeframe.from, timeframe.to]);

  const narrow = (next: TimeRange | null) => <ChartSeriesAction>
    <ChartSeriesAction.Item disabled={!next} onSelect={() => onRange(next)}>
      <ChartSeriesAction.ItemIcon><FilterIcon /></ChartSeriesAction.ItemIcon>
      이 시간대 Problem만 보기
    </ChartSeriesAction.Item>
  </ChartSeriesAction>;

  const selectAction = (_series: unknown, domains: XYChartSelectedDomains) => {
    const picked = domains.map((domain) => domain["trend-x"]).find((value) => value !== undefined);
    if (!picked) return null;
    const next = { from: toTime(picked[0]), to: toTime(picked[1]) };
    if (!Number.isFinite(next.from) || !Number.isFinite(next.to)) return null;
    return <Button variant="emphasized" onClick={() => onRange(next)}><Button.Prefix><FilterIcon /></Button.Prefix>선택 구간 Problem만 보기</Button>;
  };

  return <section className="graph-panel problem-trend" aria-label="Problem 추이">
    <div className="problem-trend-heading">
      <h2>Problem 추이 <span className="panel-badge">{problems.length}</span></h2>
      <span className="problem-trend-legend">{Object.values(SERIES).map((series) => <span key={series.name}><i style={{ background: series.color }} />{series.name}</span>)}</span>
      <p>시작 시각 기준, {stepLabel(step)} 단위. 차트를 확대하거나 막대의 툴팁 메뉴로 구간을 고르면 목록이 그 시간대로 좁혀집니다.</p>
      {range && <span className="problem-trend-range">
        <b>{formatRange(range)}</b>
        <Button size="condensed" onClick={() => onRange(null)}>해제</Button>
      </span>}
    </div>
    <XYChart data={[{}]} height={130} loading={isLoading}>
      <XYChart.BarSeries
        data={data}
        variant="stack"
        x0Accessor="x0"
        x1Accessor="x1"
        y1Accessor="y1"
        seriesIdAccessor="seriesId"
        nameAccessor="name"
        xAxisId="trend-x"
        yAxisId="trend-y"
        color={({ seriesId }) => SERIES[seriesId as keyof typeof SERIES].color}
        actions={(item) => narrow(rangeOfAction(item))}
      />
      {/* Zoom and range are one thing: zooming or panning the chart narrows the list to what it shows,
          and a range picked any other way (tooltip, selection, "해제") moves the zoom to it. */}
      <XYChart.XAxis
        id="trend-x"
        type="time"
        position="bottom"
        min={new Date(timeframe.from)}
        max={new Date(timeframe.to)}
        currentZoom={zoom}
        onZoomChange={(start, end, type) => {
          const next = { from: toTime(start), to: toTime(end) };
          const whole = next.from <= timeframe.from && next.to >= timeframe.to;
          onRange(type === "reset" || whole || !Number.isFinite(next.from) || !Number.isFinite(next.to) ? null : next);
        }}
      />
      <XYChart.YAxis id="trend-y" type="numerical" position="left" />
      <XYChart.Select actions={selectAction} />
      {/* Strato's legend reads the first series' type and throws on a chart with none - empty while
          loading, or a timeframe without problems ("Cannot read properties of undefined (reading
          'type')", strato-components 3.14.1). The heading carries the legend instead. */}
      <XYChart.Legend hidden />
    </XYChart>
  </section>;
};

const stepLabel = (step: number) => (step >= 24 * HOUR ? `${step / (24 * HOUR)}일` : step >= HOUR ? `${step / HOUR}시간` : `${step / MINUTE}분`);
