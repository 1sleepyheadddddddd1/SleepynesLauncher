import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Places in the app's frame that a page fills from inside its own component: tabs on the panel's top edge, and Home's bottom bar. */
export const FrameSlots = createContext<{ tabs: HTMLElement | null; bottom: HTMLElement | null }>({ tabs: null, bottom: null });

export function PanelTabs({ children }: { children: ReactNode }) {
  const { tabs } = useContext(FrameSlots);
  return tabs && createPortal(children, tabs);
}

export function BottomBar({ children }: { children: ReactNode }) {
  const { bottom } = useContext(FrameSlots);
  return bottom && createPortal(children, bottom);
}
