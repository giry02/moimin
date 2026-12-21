import { useEffect, useState } from 'react';
import { isLocalBackend } from './localBackend.ts';

export interface AiRuntimeCapabilities {
  planningConfigured: boolean;
  chatConfigured: boolean;
  roomAnswerConfigured: boolean;
  venueAnswerConfigured: boolean;
  recordSearchAvailable: boolean;
}

export function parseAiRuntimeCapabilities(value: unknown): AiRuntimeCapabilities | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const {planningConfigured,chatConfigured,roomAnswerConfigured,venueAnswerConfigured,recordSearchAvailable}=candidate;
  if (typeof planningConfigured!=='boolean' || typeof chatConfigured!=='boolean'
    || typeof roomAnswerConfigured!=='boolean' || typeof venueAnswerConfigured!=='boolean' || typeof recordSearchAvailable!=='boolean') return null;
  return {planningConfigured,chatConfigured,roomAnswerConfigured,venueAnswerConfigured,recordSearchAvailable};
}

/** A configured endpoint in the build is not proof that an external model is configured on the account server. */
export function useAiRuntimeStatus(enabled = true) {
  const managed = isLocalBackend() && enabled;
  const [state,setState] = useState<{capabilities:AiRuntimeCapabilities|null; checking:boolean}>({capabilities:null,checking:managed});
  useEffect(() => {
    if (!managed) return;
    const controller = new AbortController();
    setState({capabilities:null,checking:true});
    void fetch('/api/ai/status',{cache:'no-store',credentials:'same-origin',signal:controller.signal})
      .then(async response => response.ok ? parseAiRuntimeCapabilities(await response.json()) : null)
      .then(capabilities => { if(!controller.signal.aborted) setState({capabilities,checking:false}); })
      .catch(() => { if(!controller.signal.aborted) setState({capabilities:null,checking:false}); });
    return () => controller.abort();
  },[managed]);
  return {managed,...state};
}
