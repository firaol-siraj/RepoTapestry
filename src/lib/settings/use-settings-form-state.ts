"use client";

import { useState, type Dispatch, type SetStateAction } from "react";

/** Minimal saved/draft state shared by settings forms. */
export function useSettingsFormState<T>(
  initialValue: T | (() => T),
  equals: (left: T, right: T) => boolean,
): {
  saved: T;
  draft: T;
  setSaved: Dispatch<SetStateAction<T>>;
  setDraft: Dispatch<SetStateAction<T>>;
  dirty: boolean;
  resetDraft: () => void;
  markSaved: (value: T) => void;
} {
  const [saved, setSaved] = useState(initialValue);
  const [draft, setDraft] = useState(initialValue);

  return {
    saved,
    draft,
    setSaved,
    setDraft,
    dirty: !equals(saved, draft),
    resetDraft: () => setDraft(saved),
    markSaved: (value) => {
      setSaved(value);
      setDraft(value);
    },
  };
}
