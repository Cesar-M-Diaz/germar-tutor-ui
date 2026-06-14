interface Props {
  src: string;
  title: string;
}

export function AudioPlayer({ src, title }: Props) {
  return (
    <div className="rounded-t-lg border-t border-zinc-800 bg-zinc-900 p-4">
      <p className="text-sm text-zinc-500">Audio player placeholder: {title} ({src})</p>
    </div>
  );
}
