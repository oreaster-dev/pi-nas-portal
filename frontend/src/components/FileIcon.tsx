import {
  File, FileArchive, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder,
} from "lucide-react";

const KIND_COLORS: Record<string, string> = {
  folder: "text-amber-400",
  image: "text-emerald-500",
  video: "text-violet-500",
  audio: "text-sky-500",
  document: "text-rose-400",
  code: "text-cyan-500",
  archive: "text-orange-400",
  other: "text-slate-400",
};

export function FileTypeIcon({ kind, size = 20, className = "" }: {
  kind: string; size?: number; className?: string;
}) {
  const color = KIND_COLORS[kind] ?? KIND_COLORS.other;
  const props = { size, className: `${color} ${className}` };
  switch (kind) {
    case "folder": return <Folder {...props} fill="currentColor" fillOpacity={0.25} />;
    case "image": return <FileImage {...props} />;
    case "video": return <FileVideo {...props} />;
    case "audio": return <FileAudio {...props} />;
    case "document": return <FileText {...props} />;
    case "code": return <FileCode {...props} />;
    case "archive": return <FileArchive {...props} />;
    default: return <File {...props} />;
  }
}
