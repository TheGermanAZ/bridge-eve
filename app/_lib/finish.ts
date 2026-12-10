/**
 * The studio's two finishes. Blueprint is the dark default; Daylight is the warm light finish.
 * The finish lives on `<html data-finish>` (CSS variables) and the `.dark` class (Tailwind's
 * `dark:` variant and shadcn), and is remembered in localStorage when storage is available.
 */
export type Finish = "blueprint" | "daylight";

export const FINISH_STORAGE_KEY = "bridge-eve:finish";

export function isFinish(value: unknown): value is Finish {
  return value === "blueprint" || value === "daylight";
}

export function readStoredFinish(): Finish | null {
  try {
    const stored = window.localStorage.getItem(FINISH_STORAGE_KEY);
    return isFinish(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function currentFinish(): Finish {
  const value = document.documentElement.dataset.finish;
  return isFinish(value) ? value : "blueprint";
}

export function applyFinish(finish: Finish, persist = true): void {
  const root = document.documentElement;
  root.dataset.finish = finish;
  root.classList.toggle("dark", finish === "blueprint");
  root.style.colorScheme = finish === "blueprint" ? "dark" : "light";
  if (!persist) return;
  try {
    window.localStorage.setItem(FINISH_STORAGE_KEY, finish);
  } catch {
    // Private mode or blocked storage: the finish still applies for this visit.
  }
}

/** Runs in <head> before first paint so a saved Daylight finish never flashes Blueprint. */
export const FINISH_BOOT_SCRIPT = `(function(){try{var f=localStorage.getItem(${JSON.stringify(
  FINISH_STORAGE_KEY,
)});if(f==="daylight"){var r=document.documentElement;r.dataset.finish="daylight";r.classList.remove("dark");r.style.colorScheme="light";}}catch(e){}})();`;
