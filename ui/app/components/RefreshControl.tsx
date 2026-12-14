import React, { useEffect, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Select } from "@dynatrace/strato-components/forms";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import { RefreshAutoIcon, RefreshIcon } from "@dynatrace/strato-icons";

/**
 * Auto-refresh cadences offered next to the timeframe selector. `null` means "Off".
 *
 * One minute is the shortest: every refresh reruns all of a page's queries - 17 on the topology
 * page - and the data under them does not move faster than that.
 */
const INTERVALS: { value: string; label: string; ms: number | null }[] = [
  { value: "off", label: "Off", ms: null },
  { value: "1m", label: "1 min", ms: 60_000 },
  { value: "5m", label: "5 min", ms: 300_000 },
  { value: "15m", label: "15 min", ms: 900_000 },
  { value: "1h", label: "1 hour", ms: 3_600_000 },
];

const secondsUntil = (time: number) => Math.max(0, Math.ceil((time - Date.now()) / 1000));
const formatCountdown = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const formatClock = (epoch: number) => new Date(epoch).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/**
 * Time left until the next refresh. A component of its own, so a tick redraws these few digits and
 * not the page. It reads the clock rather than counting ticks: a background tab throttles timers,
 * and a counted number would come back wrong.
 */
const Countdown = ({ until }: { until: number }) => {
  const [seconds, setSeconds] = useState(() => secondsUntil(until));
  useEffect(() => {
    const tick = () => setSeconds(secondsUntil(until));
    tick();
    // Four looks a second, so no number is skipped; an unchanged one does not redraw.
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [until]);
  return <span className="refresh-countdown" aria-hidden="true">{formatCountdown(seconds)}</span>;
};

export type RefreshControlProps = {
  intervalMs: number | null;
  /** When the next automatic refresh is due, epoch ms; null when it is off. */
  nextAt: number | null;
  /** When the page last asked for its data, epoch ms. */
  refreshedAt: number;
  onIntervalChange: (intervalMs: number | null) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
};

export const RefreshControl = ({ intervalMs, nextAt, refreshedAt, onIntervalChange, onRefresh, isRefreshing }: RefreshControlProps) => {
  const selected = INTERVALS.find((interval) => interval.ms === intervalMs) ?? INTERVALS[0];

  return (
    <Flex alignItems="center" gap={4}>
      <Select
        name="auto-refresh-interval"
        aria-label="Auto-refresh interval"
        value={selected.value}
        onChange={(value) => onIntervalChange(INTERVALS.find((interval) => interval.value === value)?.ms ?? null)}
      >
        <Select.Trigger>
          <Select.DisplayValue>
            <Select.Prefix><RefreshAutoIcon /></Select.Prefix>
            <Text as="p">{selected.label}{nextAt !== null && <> · <Countdown until={nextAt} /></>}</Text>
          </Select.DisplayValue>
        </Select.Trigger>
        <Select.Content>
          {INTERVALS.map((interval) => <Select.Option key={interval.value} value={interval.value}>{interval.label}</Select.Option>)}
        </Select.Content>
      </Select>
      {/* Emphasized and labelled like the controls beside it: as a bare icon in the default variant it
          sat light on a light background, and people looked for a refresh button that was already there. */}
      <div className="refresh-now">
      <Button variant="emphasized" aria-label="Refresh now" onClick={onRefresh} loading={isRefreshing}>
        <Button.Prefix><RefreshIcon /></Button.Prefix>
        Refresh
      </Button>
      <span className="refresh-updated">{isRefreshing ? "Updating…" : `Updated ${formatClock(refreshedAt)}`}</span>
      </div>
    </Flex>
  );
};
