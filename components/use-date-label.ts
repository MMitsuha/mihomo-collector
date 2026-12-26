import { useSyncExternalStore } from "react";
import { initialDateLabel, localDateLabel } from "./format";

const subscribe = () => () => {};

export function useDateLabel() {
  return useSyncExternalStore(subscribe, () => localDateLabel, () => initialDateLabel);
}
