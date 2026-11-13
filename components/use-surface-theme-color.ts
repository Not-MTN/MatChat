"use client";
import { useEffect } from "react";

/** Match browser chrome to the current surface without changing the manifest. */
export function useSurfaceThemeColor(immersive: boolean) {
  useEffect(() => {
    const elements = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const original = elements.map((element) => element.content);
    const apply = () => {
      const color = immersive ? "#0a0f1f" : document.documentElement.classList.contains("day") ? "#f4f6fb" : "#0b1220";
      elements.forEach((element) => { element.content = color; });
    };
    apply();
    const observer = new window.MutationObserver(apply);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => { observer.disconnect(); elements.forEach((element, index) => { element.content = original[index]; }); };
  }, [immersive]);
}
