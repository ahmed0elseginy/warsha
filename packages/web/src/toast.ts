import { create } from 'zustand';

interface Toast {
  id: number;
  text: string;
  kind: 'error' | 'info';
}

interface Toasts {
  list: Toast[];
  push: (text: string, kind?: Toast['kind']) => void;
  drop: (id: number) => void;
}

let next = 1;

export const useToasts = create<Toasts>((set) => ({
  list: [],
  push: (text, kind = 'error') => {
    const id = next++;
    set((s) => ({ list: [...s.list.slice(-3), { id, text, kind }] }));
    setTimeout(() => set((s) => ({ list: s.list.filter((t) => t.id !== id) })), kind === 'error' ? 8000 : 4000);
  },
  drop: (id) => set((s) => ({ list: s.list.filter((t) => t.id !== id) })),
}));
