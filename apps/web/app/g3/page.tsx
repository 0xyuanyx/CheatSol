import { publicJudgingDemo } from "../public-demo/config";

export default async function Page() {
  if (publicJudgingDemo) {
    const { RecordedComparison } = await import("../public-demo/evidence");
    return <RecordedComparison />;
  }
  const { default: LocalLab } = await import("./local-lab");
  return <LocalLab />;
}
