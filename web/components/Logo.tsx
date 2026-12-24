/** The Yaver mark and name. The shape is the same as in brand/make_icons.py. */
export default function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <svg viewBox="0 0 512 512" aria-hidden className="h-9 w-9">
        <rect width="512" height="512" rx="115" className="fill-brand" />
        <g fill="#fff" transform="translate(146.2 128) scale(1.8156)"><circle cx="25" cy="25" r="25" /><path d="M121 3H78L44 82V141H77V82Z" /></g>
      </svg>
      <span className="text-xl font-bold tracking-tight text-surface-50">Yaver</span>
    </span>
  );
}
