export default function BrandMark() {
  return (
    <span className="mark" aria-hidden="true">
      <svg viewBox="0 0 64 64">
        <path
          d="M14.5 17.5h19a6 6 0 0 1 6 6v6a6 6 0 0 1-6 6H25l-5.5 4.6V35.5h-5a6 6 0 0 1-6-6v-6a6 6 0 0 1 6-6z"
          fill="#FFFFFF"
          opacity=".4"
        />
        <path
          d="M30.5 26h15.5a5.5 5.5 0 0 1 5.5 5.5v5a5.5 5.5 0 0 1-5.5 5.5H39l-4.5 3.8V42h-4a5.5 5.5 0 0 1-5.5-5.5v-5A5.5 5.5 0 0 1 30.5 26z"
          fill="#FFFFFF"
        />
        <g fill="#2563EB">
          <circle cx="36.4" cy="34" r="1.4" />
          <circle cx="41.4" cy="34" r="1.4" />
          <circle cx="46.4" cy="34" r="1.4" />
        </g>
      </svg>
    </span>
  );
}
