import { friendlyErrorMessage } from "@stridebot/contract/api";
import { useCallback, useEffect, useRef, useState } from "react";

/** Load-on-mount + pull-to-refresh data hook with error surfacing. */
export function useRefreshable<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  // Monotonic run id: overlapping loads (mount + pull-to-refresh, or
  // two rapid refreshes) must not let a slow older response overwrite
  // a newer one when it lands last.
  const runSeq = useRef(0);

  const run = useCallback(async (isRefresh: boolean) => {
    const seq = ++runSeq.current;
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const next = await loadRef.current();
      if (seq !== runSeq.current) return; // superseded by a newer run
      setData(next);
      setError(null);
    } catch (e) {
      if (seq !== runSeq.current) return;
      setError(friendlyErrorMessage(e));
    } finally {
      if (seq === runSeq.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void run(false);
  }, [run]);

  const refresh = useCallback(() => run(true), [run]);
  return { data, error, loading, refreshing, refresh, setData };
}
