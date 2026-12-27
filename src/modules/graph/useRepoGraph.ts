import { useCallback, useEffect, useRef, useState } from 'react';
import { useModuleApi } from '../../core';
import type { RepoGraph } from '../../types';
import { trimTrailingSep } from '../../paths';

/** `graph` stays on screen while a newer one is built, or after that build fails. */
export type RepoGraphState =
  | { phase: 'building'; graph: RepoGraph | null; message: string }
  | { phase: 'ready'; graph: RepoGraph; stale: boolean }
  | { phase: 'failed'; graph: RepoGraph | null; cancelled: boolean; error: string };

const HOVER_CHECK_MS = 5000;

function sameGitStatus(a: RepoGraph, b: RepoGraph): boolean {
  return a.files.every((f, i) => f.gitStatus === b.files[i].gitStatus);
}

export function useRepoGraph(rootDir: string) {
  const { host, events } = useModuleApi();
  const [state, setState] = useState<RepoGraphState>({ phase: 'building', graph: null, message: 'Opening...' });
  // Only the newest build or check may update the state.
  const seqRef = useRef(0);
  const maxFilesRef = useRef<number | undefined>(undefined);
  const lastCheckRef = useRef(0);

  const build = useCallback(
    async (maxFiles?: number) => {
      const seq = ++seqRef.current;
      if (maxFiles !== undefined) maxFilesRef.current = maxFiles;
      setState((prev) => ({ phase: 'building', graph: prev.graph, message: 'Starting...' }));
      const result = await host.graph
        .build({ rootDir, maxFiles: maxFilesRef.current })
        .catch((err: unknown) => ({ ok: false as const, cancelled: false, error: String(err) }));
      if (seq !== seqRef.current) return;
      setState((prev) =>
        result.ok
          ? { phase: 'ready', graph: result.graph, stale: false }
          : { phase: 'failed', graph: prev.graph, cancelled: result.cancelled, error: result.error }
      );
    },
    [host, rootDir]
  );

  const cancel = useCallback(() => void host.graph.cancel(rootDir), [host, rootDir]);

  /** Picks up new Git status, and whether files changed, without scanning again. */
  const check = useCallback(async () => {
    lastCheckRef.current = Date.now();
    const seq = seqRef.current;
    const cached = await host.graph.getCached(rootDir).catch(() => null);
    if (!cached || seq !== seqRef.current) return;
    setState((prev) => {
      if (prev.phase !== 'ready' || prev.graph.builtAt !== cached.graph.builtAt) return prev;
      const graph = sameGitStatus(prev.graph, cached.graph) ? prev.graph : cached.graph;
      return graph === prev.graph && prev.stale === cached.stale
        ? prev
        : { phase: 'ready', graph, stale: cached.stale };
    });
  }, [host, rootDir]);

  const checkOnHover = useCallback(() => {
    if (Date.now() - lastCheckRef.current > HOVER_CHECK_MS) void check();
  }, [check]);

  useEffect(() => {
    const seq = ++seqRef.current;
    void host.graph
      .getCached(rootDir)
      .catch(() => null)
      .then((cached) => {
        if (seq !== seqRef.current) return;
        if (cached) setState({ phase: 'ready', ...cached });
        else void build();
      });
    return () => {
      seqRef.current++;
    };
  }, [host, rootDir, build]);

  useEffect(() => {
    const root = trimTrailingSep(rootDir);
    return host.graph.onProgress((event) => {
      if (trimTrailingSep(event.rootDir) !== root) return;
      setState((prev) => (prev.phase === 'building' ? { ...prev, message: event.message } : prev));
    });
  }, [host, rootDir]);

  useEffect(() => {
    const onChange = () => void check();
    window.addEventListener('focus', onChange);
    const cleanups = [
      host.git.onChanged(onChange),
      events.on('fs:refresh', onChange),
      events.on('fs:saved', onChange),
      events.on('fs:renamed', onChange),
      events.on('fs:trashed', onChange),
    ];
    return () => {
      window.removeEventListener('focus', onChange);
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [host, events, check]);

  return { state, build, cancel, checkOnHover };
}
