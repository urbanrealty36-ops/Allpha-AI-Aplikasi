import RequireSession from "../../components/RequireSession";
import LiveCharacterStudio from "../../components/live-character/LiveCharacterStudio";

export default function LiveCharacterPage() {
  return (
    <RequireSession title="Live AI Character" description="Masuk untuk menghadirkan dan mengobrol dengan karakter AI 3D.">
      <LiveCharacterStudio />
    </RequireSession>
  );
}
