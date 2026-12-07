import { useEffect, useState } from 'react';

const steps = [
  {
    title: '欢迎使用 QuickTalk',
    body: '这是你的素材与快捷语面板。先花 1 分钟认识主要区域，之后可以随时在设置里重新查看。',
    selector: '.tabs',
    top: false
  },
  {
    title: '找素材',
    body: '用搜索、面包屑和文件夹进入目录；搜索只查当前文件夹，进入深层目录后继续搜索即可。',
    selector: '[data-guide="search"]',
    top: false
  },
  {
    title: '预览与取用',
    body: '点击图片卡打开预览，点「取用」会恢复上次聊天窗口并自动粘贴；失败时只复制，不会自动发送。',
    selector: '[data-guide="content"]',
    top: true
  },
  {
    title: '批量选择',
    body: '在素材区按住 Ctrl（Mac 为 ⌘）点选多个文件，或按住 Shift 连续选择；底部会出现「批量取用 / 仅复制 / 删除」。批量取用目前仅支持图片。',
    selector: '[data-guide="content"]',
    top: false
  },
  {
    title: '上传与管理',
    body: '点「上传素材」选择文件；文件卡右键可以重命名、移动到其他文件夹或删除。底部还能新建文件夹。',
    selector: '[data-guide="upload"]',
    top: false
  },
  {
    title: '快捷语',
    body: '切到「快捷语」保存常用话术。保存时自动转台湾繁体，列表里可以搜索、收藏，并一键取用。',
    selector: '[data-guide="phrases"]',
    top: false
  },
  {
    title: '悬浮球与快捷键',
    body: '桌面上的双气泡悬浮球可以拖动、贴边和点击开合面板；Alt+Space 也能随时唤起并记录聊天窗口。',
    selector: null,
    top: true
  },
  {
    title: '状态与设置',
    body: '标题栏显示在线/离线；设置里可以开机自启、修改密码、查看网关地址和重新打开这份引导。',
    selector: '[data-guide="settings"]',
    top: false
  }
] as const;

export const ONBOARDING_STEP_COUNT = steps.length;

function rectFor(selector: string | null) {
  if (!selector) return null;
  const el = document.querySelector(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return rect;
}

export default function Onboarding({ onDone }: { onDone: () => void }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const step = steps[index]!;

  useEffect(() => {
    const update = () => setRect(rectFor(step.selector));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [step.selector]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [onDone]);

  const centered = !rect;
  const cardStyle = centered
    ? undefined
    : step.top
      ? { top: 20 }
      : { bottom: 20 };

  return (
    <div className="tour-overlay" role="dialog" aria-modal="true" aria-label="首次使用引导">
      {rect ? (
        <div
          className="tour-spotlight"
          style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }}
        />
      ) : null}
      <div
        className={`tour-card ${centered ? 'centered' : ''}`}
        style={cardStyle}
      >
        <div className="tour-meta">
          <span>第 {index + 1} / {steps.length} 步</span>
          <button onClick={onDone}>跳过</button>
        </div>
        <h3>{step.title}</h3>
        <p>{step.body}</p>
        <div className="tour-dots" aria-hidden="true">
          {steps.map((_, dot) => <i key={dot} className={dot === index ? 'on' : ''} />)}
        </div>
        <div className="tour-actions">
          <button className="secondary small" disabled={index === 0} onClick={() => setIndex(index - 1)}>上一步</button>
          <button className="copybtn" onClick={() => (index === steps.length - 1 ? onDone() : setIndex(index + 1))}>
            {index === steps.length - 1 ? '开始使用' : '下一步'}
          </button>
        </div>
      </div>
    </div>
  );
}
