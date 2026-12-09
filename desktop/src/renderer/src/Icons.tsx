type IconName =
  | 'search'
  | 'folder'
  | 'list'
  | 'grid'
  | 'filter'
  | 'sliders'
  | 'close'
  | 'pin'
  | 'pin-filled'
  | 'plus'
  | 'star'
  | 'chevron'
  | 'check'
  | 'copy'
  | 'edit'
  | 'trash'
  | 'cloud-off'
  | 'upload'
  | 'file'
  | 'manage'
  | 'minimize'
  | 'maximize'
  | 'restore'
  | 'sort'
  | 'move'
  | 'eye'
  | 'chevron-down'
  | 'image'
  | 'play'
  | 'warning';

export function Icon({ name, className = 'ico' }: { name: IconName; className?: string }) {
  const common = {
    className,
    viewBox: '0 0 24 24',
    'aria-hidden': true
  } as const;

  switch (name) {
    case 'search':
      return (
        <svg {...common}>
          <circle cx="10.8" cy="10.8" r="6.3" />
          <path d="m15.4 15.4 4.2 4.2" />
        </svg>
      );
    case 'folder':
      return (
        <svg {...common}>
          <path d="M3.5 7.2a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
        </svg>
      );
    case 'list':
      return (
        <svg {...common}>
          <path d="M8 6h12M8 12h12M8 18h12" />
          <circle cx="4" cy="6" r=".9" />
          <circle cx="4" cy="12" r=".9" />
          <circle cx="4" cy="18" r=".9" />
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="6.2" height="6.2" rx="1.2" />
          <rect x="13.8" y="4" width="6.2" height="6.2" rx="1.2" />
          <rect x="4" y="13.8" width="6.2" height="6.2" rx="1.2" />
          <rect x="13.8" y="13.8" width="6.2" height="6.2" rx="1.2" />
        </svg>
      );
    case 'filter':
      return (
        <svg {...common}>
          <path d="M4 5h16l-6.4 7.2v5.2L10.4 19v-6.8Z" />
        </svg>
      );
    case 'sliders':
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
          <circle cx="9" cy="7" r="1.8" />
          <circle cx="15" cy="12" r="1.8" />
          <circle cx="8" cy="17" r="1.8" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      );
    case 'pin':
      return (
        <svg {...common}>
          <path d="M9.2 4.2h5.6" />
          <path d="M10.2 4.2v3.6L8.2 11h7.6l-2-3.2V4.2" />
          <path d="M12 11v7.8" />
        </svg>
      );
    case 'pin-filled':
      return (
        <svg {...common}>
          <path d="M9.2 4.2h5.6" />
          <path
            d="M10.2 4.2v3.6L8.2 11h7.6l-2-3.2V4.2Z"
            style={{ fill: 'currentColor', stroke: 'none' }}
          />
          <path d="M12 11v7.8" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case 'star':
      return (
        <svg {...common}>
          <path d="m12 3.6 2.5 5.1 5.6.8-4 4 .9 5.6-5-2.7-5 2.7.9-5.6-4-4 5.6-.8Z" />
        </svg>
      );
    case 'chevron':
      return (
        <svg {...common}>
          <path d="m9 6 6 6-6 6" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="m5 12.5 4.2 4.2L19 6.8" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...common}>
          <rect x="8.4" y="8.4" width="11.2" height="11.2" rx="2.6" />
          <path d="M15.6 8.4V6.4A2.4 2.4 0 0 0 13.2 4H6.4A2.4 2.4 0 0 0 4 6.4v6.8a2.4 2.4 0 0 0 2.5 2.4h2" />
        </svg>
      );
    case 'edit':
      return (
        <svg {...common}>
          <path d="M4.4 19.6h4l9.8-9.8a2 2 0 0 0-2.8-2.8L5.6 16.8Z" />
          <path d="m13.8 8.6 2.8 2.8" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...common}>
          <path d="M4.2 7h15.6M9.2 7V4.8h5.6V7M6.6 7l.9 12.2h9l.9-12.2" />
        </svg>
      );
    case 'cloud-off':
      return (
        <svg {...common}>
          <path d="M6.2 17.5h10.9a3.8 3.8 0 0 0 1.2-7.4A5.4 5.4 0 0 0 7.6 8.4" />
          <path d="m5.2 5.2 13.6 13.6" />
        </svg>
      );
    case 'upload':
      return (
        <svg {...common}>
          <path d="M12 16V4.8M7.6 9.2 12 4.8l4.4 4.4" />
          <path d="M4.5 15.5v2.3a1.7 1.7 0 0 0 1.7 1.7h11.6a1.7 1.7 0 0 0 1.7-1.7v-2.3" />
        </svg>
      );
    case 'file':
      return (
        <svg {...common}>
          <path d="M6 3.8h7.2L18 8.6v11.6H6Z" />
          <path d="M13.2 3.8v4.8H18" />
        </svg>
      );
    case 'manage':
      return (
        <svg {...common}>
          <path d="M3.2 8.4A2.4 2.4 0 0 1 5.6 6h3.3l2.1 2.3h7.4a2.4 2.4 0 0 1 2.4 2.4v7.1a2.4 2.4 0 0 1-2.4 2.4H5.6a2.4 2.4 0 0 1-2.4-2.4Z" />
          <path d="M12.6 13.2h6.4M16.2 10.4l2.8 2.8-2.8 2.8" />
        </svg>
      );
    case 'minimize':
      return (
        <svg {...common}>
          <path d="M5.5 12h13" />
        </svg>
      );
    case 'maximize':
      return (
        <svg {...common}>
          <rect x="5.5" y="5.5" width="13" height="13" rx="2.2" />
        </svg>
      );
    case 'restore':
      return (
        <svg {...common}>
          <rect x="4.5" y="7.5" width="11" height="11" rx="2" />
          <path d="M8.5 7.5V6.3a1.8 1.8 0 0 1 1.8-1.8h7.4a1.8 1.8 0 0 1 1.8 1.8v7.4a1.8 1.8 0 0 1-1.8 1.8h-1.2" />
        </svg>
      );
    case 'sort':
      return (
        <svg {...common}>
          <path d="M4 6.5h9M4 11.5h6M4 16.5h3" />
          <path d="M17.5 6.5v11M14.5 14.5l3 3 3-3" />
        </svg>
      );
    case 'move':
      return (
        <svg {...common}>
          <path d="M3.8 12h14.4" />
          <path d="m13.4 7.2 4.8 4.8-4.8 4.8" />
          <path d="M3.8 6.6v10.8" />
        </svg>
      );
    case 'eye':
      return (
        <svg {...common}>
          <path d="M3.5 12s3.2-5.2 8.5-5.2S20.5 12 20.5 12s-3.2 5.2-8.5 5.2S3.5 12 3.5 12Z" />
          <circle cx="12" cy="12" r="2.4" />
        </svg>
      );
    case 'chevron-down':
      return (
        <svg {...common}>
          <path d="m6.5 9.2 5.5 5.5 5.5-5.5" />
        </svg>
      );
    case 'image':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
          <circle cx="9" cy="9.5" r="1.5" />
          <path d="m5.5 17 4.4-4.6 2.9 2.9 2.1-2.1 3.6 3.8" />
        </svg>
      );
    case 'play':
      return (
        <svg {...common}>
          <path d="M9 7.5v9l7.5-4.5z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'warning':
      return (
        <svg {...common}>
          <path d="M12 4.2 21 19H3Z" />
          <path d="M12 9.5v4.2" />
          <circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    default:
      return null;
  }
}

export type { IconName };
