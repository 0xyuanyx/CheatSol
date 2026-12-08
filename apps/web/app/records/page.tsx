import { publicJudgingDemo } from "../public-demo/config";

export default async function Page() {
  if (publicJudgingDemo) {
    const { RecordedIndex } = await import("../public-demo/evidence");
    return <RecordedIndex />;
  }
  const { default: LocalRecords } = await import("./local-records");
  return <LocalRecords />;
}
