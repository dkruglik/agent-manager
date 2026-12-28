import type { AgentResources } from './api';
import { decodeResponse } from './apiResponse';

// The read behind the pane header's figures. It lives beside the lazy PaneResources chunk, not in
// api.ts, so the entry chunk does not carry it.
export const getAgentResources = (id: string): Promise<AgentResources | null> =>
  fetch(`/api/agents/${encodeURIComponent(id)}`)
    .then((r) => decodeResponse<{ resources?: AgentResources }>(r))
    .then((a) => a.resources ?? null);
