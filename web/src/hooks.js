import { useCallback, useEffect, useRef, useState } from 'react';

// Runs an async loader now, then again every `ms` while the tab is visible.
export function useLive(loader, deps = [], ms = 8000) {
  const [state, setState] = useState({ data: undefined, error: null, loading: true });
  const ref = useRef(loader);
  ref.current = loader;
  const gen = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const data = await ref.current();
      if (mine === gen.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (mine === gen.current) setState((s) => ({ data: s.data, error, loading: false }));
    }
  }, []);

  useEffect(() => {
    setState({ data: undefined, error: null, loading: true });
    reload();
    if (!ms) return undefined;
    const id = setInterval(() => {
      if (!document.hidden) reload();
    }, ms);
    const onVis = () => !document.hidden && reload();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      gen.current++;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ...state, reload };
}

export function useHashRoute() {
  const read = () => window.location.hash.replace(/^#/, '') || '/';
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
