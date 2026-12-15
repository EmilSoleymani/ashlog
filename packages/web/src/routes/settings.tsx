import { ApiTokens } from "@/components/api-tokens.tsx";

/** Settings for the whole install. Boards, columns, labels and channels join it later. */
export function Settings() {
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <h1 className="text-xl font-semibold">Settings</h1>
      <ApiTokens />
    </div>
  );
}
