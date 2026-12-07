import type { FlagDefaults } from '@floway-dev/upstream';
import { customUpstreamModule } from '@floway-dev/upstream-custom';

export const CLUSTER_DEFAULT_FLAGS: FlagDefaults = customUpstreamModule.defaultFlags;
