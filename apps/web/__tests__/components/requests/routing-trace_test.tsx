import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RoutingTrace } from '../../../src/components/requests/routing-trace';
import { i18n } from '../../../src/i18n';
import { renderInApp } from '../../render';

describe('RoutingTrace', () => {
  it('renders nothing when routing data is absent', () => {
    const { container } = renderInApp(<RoutingTrace routing={undefined} />);
    expect(container.textContent).toBe('');
  });

  it('renders candidate order, cluster › member labels, local badge, outcomes, and not-tried rows', () => {
    renderInApp(
      <RoutingTrace
        routing={{
          candidates: [
            { upstreamId: 'm1', upstreamName: 'Seat A', cluster: { id: 'c1', name: 'Pool' }, modelId: 'gpt-5' },
            { upstreamId: 'm2', upstreamName: 'Seat B', cluster: { id: 'c1', name: 'Pool' }, modelId: 'gpt-5' },
            { upstreamId: 'u3', upstreamName: 'Fallback', modelId: 'gpt-5' },
          ],
          attempts: [
            { upstreamId: 'm1', modelId: 'gpt-5', outcome: 'status', status: 429, local: true, durationMs: 2 },
            { upstreamId: 'm2', modelId: 'gpt-5', outcome: 'ok', status: 200, local: false, durationMs: 410 },
          ],
        }}
      />,
    );

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain('Pool › Seat A');
    expect(rows[0]!.textContent).toContain('429');
    expect(rows[0]!.textContent).toContain(i18n.t('requests.routing.local'));
    expect(rows[1]!.textContent).toContain('Pool › Seat B');
    expect(rows[1]!.textContent).toContain('200');
    expect(rows[2]!.textContent).toContain('Fallback');
    expect(rows[2]!.textContent).toContain(i18n.t('requests.routing.notTried'));
  });
});
