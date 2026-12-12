import type { FlagDefaults } from '@floway-dev/upstream';
import { customUpstreamRegistration } from '@floway-dev/upstream-custom';

export const CLUSTER_DEFAULT_FLAGS: FlagDefaults = customUpstreamRegistration.defaultFlags;
