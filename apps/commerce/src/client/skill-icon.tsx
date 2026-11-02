import { useState } from 'react';
import builtinIcon from '../../../../assets/skill-icons/diagnose-windows-sandbox-acl.svg';
/** Skill artwork with a stable fallback when an asset is missing or cannot decode. */
const marks = [
  <>
    <path d="m16 5 10 6v10l-10 6-10-6V11L16 5Z" />
    <path d="m6 11 10 6 10-6M16 17v10M11 8l10 6" />
  </>,
  <>
    <path d="M8 10h7a7 7 0 0 1 0 14H8M24 22h-7a7 7 0 0 1 0-14h7" />
    <circle cx="8" cy="10" r="3" />
    <circle cx="24" cy="22" r="3" />
  </>,
  <>
    <rect x="6" y="6" width="8" height="8" rx="2.5" />
    <rect x="18" y="18" width="8" height="8" rx="2.5" />
    <path d="M20 6h4v8h-4a4 4 0 0 1 0-8ZM8 18h4v8H8a4 4 0 0 1 0-8Z" />
  </>,
  <>
    <path d="M16 5c0 7-4 11-11 11 7 0 11 4 11 11 0-7 4-11 11-11-7 0-11-4-11-11Z" />
    <circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="25" cy="25" r="1.5" fill="currentColor" stroke="none" />
  </>,
  <>
    <path d="M16 6v7m-9 7 6-3m12 3-6-3" />
    <circle cx="16" cy="6" r="3" />
    <circle cx="7" cy="23" r="3" />
    <circle cx="25" cy="23" r="3" />
    <path d="m16 12 4 4-4 4-4-4 4-4Z" />
  </>,
  <>
    <path d="M16 16V8a4 4 0 1 1 4 4h-8a4 4 0 1 1 4-4v16a4 4 0 1 1-4-4h8a4 4 0 1 1-4 4v-8Z" />
  </>,
];
const tones = ['blue', 'violet', 'teal', 'amber', 'rose', 'slate'];

export function SkillIcon({
  name,
  size = 44,
  src,
}: {
  name: string;
  size?: number;
  src?: string | null;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const source =
    src ||
    (name === 'diagnose-windows-sandbox-acl'
      ? `data:image/svg+xml,${encodeURIComponent(builtinIcon)}`
      : null);
  let hash = 2166136261;
  for (const character of name) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  const mark = (hash >>> 0) % marks.length;
  const tone = tones[(hash >>> 8) % tones.length];
  return (
    <span
      className={`commerce-skill-icon commerce-skill-icon--${tone} ${source && failed !== source ? 'has-image' : ''}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {source && failed !== source ? (
        <img src={source} alt="" onError={() => setFailed(source)} />
      ) : (
        <svg
          width="30"
          height="30"
          viewBox="0 0 32 32"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {marks[mark]}
        </svg>
      )}
    </span>
  );
}
