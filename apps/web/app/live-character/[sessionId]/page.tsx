import RequireSession from "../../../components/RequireSession";
import LiveCharacterRoom from "../../../components/live-character/LiveCharacterRoom";

export default async function LiveCharacterSessionPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  return (
    <RequireSession title="Live AI Character" description="Masuk untuk bergabung ke ruang karakter AI.">
      <LiveCharacterRoom sessionId={sessionId} />
    </RequireSession>
  );
}
