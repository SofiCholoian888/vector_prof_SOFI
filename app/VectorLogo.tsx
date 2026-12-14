import { useId } from "react";

export default function VectorLogo() {
  const gradient = useId();

  return (
    <span className="logo">
      <svg className="vector-logo-icon" viewBox="0 0 44 44" aria-hidden="true">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#1bf5c4" />
            <stop offset="48%" stopColor="#0bcad7" />
            <stop offset="100%" stopColor="#3659e8" />
          </linearGradient>
        </defs>
        <path d="M6 4.5C6 2.8 7.8 1.8 9.3 2.7L39 20.1c1.7 1 1.7 3.3 0 4.3L9.3 41.3C7.8 42.2 6 41.3 6 39.5Z" fill={`url(#${gradient})`} />
        <path d="M9 5.5 31.5 22 9 38.5 17 22Z" fill="#54f3ce" opacity=".8" />
        <path d="m17 22 22-1.9c1.7 1 1.7 3.3 0 4.3L9 41.3Z" fill="#12b5e3" opacity=".75" />
        <path d="m9 5.5 22.5 16.5-14.5 0Z" fill="#0fe4a9" opacity=".7" />
      </svg>
      <b>Вектор</b>
    </span>
  );
}
