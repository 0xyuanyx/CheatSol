import { publicJudgingDemo } from "../public-demo/config";

export default async function Page() {
  if (publicJudgingDemo) {
    const { RecordedDevnet } = await import("../public-demo/evidence");
    return <RecordedDevnet />;
  }
  const { default: LocalDevnet } = await import("./local-devnet");
  return <LocalDevnet />;
}
