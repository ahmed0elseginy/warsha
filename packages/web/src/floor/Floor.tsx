import { SHIPPED } from '@warsha/contracts';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { liveAgents } from '../derive.js';
import { useProject } from '../hooks.js';
import { usePrefs } from '../prefs.js';
import { floorAspect, FloorView } from './render.js';
import { buildScene } from './scene.js';

/** The factory floor. Everything on it comes from the project's state as the node reports it. */
export function Floor({ className, fitted = false }: { className?: string; fitted?: boolean }) {
  const { t } = useTranslation();
  const { id, name, state } = useProject();
  const navigate = useNavigate();
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<FloorView | null>(null);
  const theme = usePrefs((s) => s.theme);
  const seen = useRef({ seq: -1, shipped: -1 });

  const scene = useMemo(
    () => buildScene(state, name, { review: t('nav.review'), shipped: t('stage.shipped'), bench: t('floor.bench'), vacant: t('floor.vacant') }),
    // `t` changes with the language, and the labels drawn on the floor with it.
    [state, name, t],
  );

  useEffect(() => {
    if (!canvas.current) return;
    const floor = new FloorView(canvas.current, {
      onAgent: (agentId) => void navigate({ to: '/p/$projectId/agents/$agentId', params: { projectId: id, agentId } }),
      onGate: () => void navigate({ to: '/p/$projectId/review', params: { projectId: id } }),
    });
    view.current = floor;
    seen.current = { seq: -1, shipped: -1 };
    return () => {
      floor.destroy();
      view.current = null;
    };
  }, [id, navigate]);

  useEffect(() => {
    view.current?.theme();
    // With "as the system" chosen, the colours follow the system when it changes too.
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const changed = (): void => view.current?.theme();
    system.addEventListener('change', changed);
    return () => system.removeEventListener('change', changed);
  }, [theme]);

  useEffect(() => {
    const floor = view.current;
    if (!floor) return;
    floor.setScene(scene);
    // Messages and shipments that happened while this screen is open are shown as they happen.
    const lastSeq = state.messages.at(-1)?.seq ?? 0;
    const shipped = state.tasks.filter((task) => task.stage === SHIPPED).length;
    if (seen.current.seq >= 0) {
      for (const message of state.messages) {
        if (message.seq > seen.current.seq && message.from.kind === 'agent' && message.to.kind === 'agent') {
          floor.message(message.from.agentId, message.to.agentId, message.body.split('\n')[0] ?? '');
        }
      }
      if (shipped > seen.current.shipped) floor.shipped();
    }
    seen.current = { seq: lastSeq, shipped };
  }, [scene, state]);

  const agents = liveAgents(state);
  return (
    <div className={`floor ${className ?? ''}`} style={fitted ? { aspectRatio: floorAspect(scene) } : undefined}>
      <canvas ref={canvas} role="img" aria-label={t('floor.aria', { count: agents.length })} />
      <div className="zoom">
        <button className="btn icon" aria-label={t('floor.zoom_in')} onClick={() => view.current?.zoomBy(1.25)}>
          +
        </button>
        <button className="btn icon" aria-label={t('floor.zoom_out')} onClick={() => view.current?.zoomBy(0.8)}>
          −
        </button>
        <button className="btn" onClick={() => view.current?.fit()}>
          {t('floor.fit')}
        </button>
      </div>
    </div>
  );
}
