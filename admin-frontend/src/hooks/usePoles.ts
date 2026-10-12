import { useQuery } from "@tanstack/react-query";
import { polesApi } from "../api/poles";

export function usePoles(enabled = true) {
  return useQuery({ queryKey: ["poles"], queryFn: () => polesApi.list(), enabled });
}
