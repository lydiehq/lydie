import { SymbolView } from "expo-symbols";
import type { SymbolViewProps } from "expo-symbols";
import { useWindowDimensions } from "react-native";

// As a page's own icon (`PageMark`): beyond this the words need the width more.
const MOST_SCALE = 2;

type Props = {
  name: SymbolViewProps["name"];
  size: number;
  color: string;
  weight?: SymbolViewProps["weight"];
  most?: number;
};

// A symbol that grows with the system's text size, as the words beside it do.
export function Icon({ name, size, color, weight, most = MOST_SCALE }: Props) {
  const { fontScale } = useWindowDimensions();
  return (
    <SymbolView
      name={name}
      size={Math.round(size * Math.min(Math.max(fontScale, 1), most))}
      tintColor={color}
      weight={weight}
    />
  );
}
