import { useEffect, useState } from "react";

// A value once it has stood for a while: a connection that drops and is back says nothing.
export function useSettled<T>(value: T, ms = 1500): T | null {
  const [settled, setSettled] = useState<{ value: T } | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled({ value }), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled ? settled.value : null;
}
