import { useSearchParams } from "react-router-dom";
import { FileBrowser } from "../components/FileBrowser";

export default function FilesPage() {
  const [params] = useSearchParams();
  return (
    <div className="h-full">
      <FileBrowser
        key={`${params.get("root") ?? ""}:${params.get("path") ?? ""}`}
        initialRoot={params.get("root") ?? undefined}
        initialPath={params.get("path") ?? undefined}
        searchQuery={params.get("search") ?? undefined}
      />
    </div>
  );
}
