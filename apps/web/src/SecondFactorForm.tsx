import { Button, TextField } from "@lydie/ui";
import type { FormEvent } from "react";

type Props = {
  method: "app" | "backup";
  code: string;
  onCodeChange: (code: string) => void;
  pending: boolean;
  error: string | null;
  onSubmit: () => void;
  onSwitchMethod: () => void;
};

// The two-step code after a right password, on the pages outside the app and the desktop start
// screen.
export function SecondFactorForm({
  method,
  code,
  onCodeChange,
  pending,
  error,
  onSubmit,
  onSwitchMethod,
}: Props) {
  const backup = method === "backup";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p className="text-sm text-gray-600">
        {backup
          ? "Enter one of the backup codes you saved when you turned on two-step verification."
          : "Enter the six-digit code from your authenticator app."}
      </p>
      <TextField
        key={method}
        label={backup ? "Backup code" : "Code"}
        isRequired
        value={code}
        onChange={onCodeChange}
        inputMode={backup ? "text" : "numeric"}
        autoComplete="one-time-code"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- shown in place of the password
        autoFocus
      />
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <Button type="submit" isPending={pending} isDisabled={!code.trim()}>
        Verify
      </Button>
      <Button variant="ghost" size="sm" isDisabled={pending} onPress={onSwitchMethod}>
        {backup ? "Use the app instead" : "Use a backup code"}
      </Button>
    </form>
  );
}
