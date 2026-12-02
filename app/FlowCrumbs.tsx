"use client";

import "./crumbs.css";

/**
 * FE-08: хлебные крошки «Главная → этап». Пользователь всегда видит,
 * где он находится, и одним нажатием возвращается к гипотезам или в начало.
 *
 * Крошки только навигационные: они не меняют данные и не запускают генерацию.
 */
export type Crumb = { label: string; onClick?: () => void };

export default function FlowCrumbs({ items }: { items: Crumb[] }) {
  if (!items.length) return null;
  return (
    <nav className="flow-crumbs" aria-label="Хлебные крошки">
      <ol>
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <li key={`${item.label}-${index}`} aria-current={last ? "step" : undefined}>
              {item.onClick && !last ? (
                <button type="button" onClick={item.onClick}>
                  {item.label}
                </button>
              ) : (
                <span>{item.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
