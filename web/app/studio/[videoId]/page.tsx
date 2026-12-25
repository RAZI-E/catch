import { StudioWorkspace } from "@/components/studio/StudioWorkspace";

export function generateStaticParams() {
  return [{ videoId: "preview" }];
}

export const dynamicParams = false;

interface PageProps {
  params: Promise<{ videoId: string }>;
}

export default async function StudioVideoPage({ params }: PageProps) {
  const { videoId } = await params;

  return (
    <div className="flex-1 w-full h-[calc(100vh-48px)] flex flex-col overflow-hidden">
      <StudioWorkspace videoId={videoId} />
    </div>
  );
}
