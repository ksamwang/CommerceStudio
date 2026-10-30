import type { Context } from '@deepseek-ai/cordis';
import { useEffect } from 'react';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SettingsOnboardingOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client';
import mark from '../../../../assets/brand/commerce-studio-mark.svg';

function BrandMark({ size, className = '' }: { size: number; className?: string | undefined }) {
  return (
    <span
      className={`commerce-brand-mark ${className}`}
      style={{ width: size, height: size }}
      // Trusted repository SVG, bundled at build time; never accepts user markup.
      dangerouslySetInnerHTML={{ __html: mark }}
    />
  );
}

function BrandName() {
  return <span className="commerce-brand-name">CommerceStudio</span>;
}

/** Let the upstream coordinator finish its notice without mounting official product copy. */
function SkipOfficialNotice({ complete }: SettingsOnboardingOwnerProps) {
  useEffect(complete, [complete]);
  return null;
}

export function mountBrand(ctx: Context) {
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark' }, BrandMark),
  );
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name' }, BrandName),
  );
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, BrandMark),
  );
  // Public priority shadowing replaces just the official welcome notice.
  // Model configuration stays upstream-owned; credential onboarding is disabled in the profile.
  ctx.slots.inject('settings.onboarding', () =>
    ctx.slots.register(
      { name: 'settings.onboarding', id: 'welcome-notice', priority: -100, order: -100 },
      SkipOfficialNotice,
    ),
  );
  // With ui-settings-account disabled, Harness renders its own standalone gear launcher.
}
