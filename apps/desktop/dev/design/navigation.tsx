import { Button, Icon } from "@koto/design";
import logo from "../../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset/icon-128.png";
import claude from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-claude.png";
import codex from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-codex.png";
import { groups, type Session } from "./scenes.ts";
export function Navigation({
  sessions,
  active,
  name,
  select,
  create,
  add,
  offline,
  settings,
  openSearch,
  connected,
}: {
  connected?: { label: string; busy: boolean; requestPending: boolean; canAdd: boolean };
  sessions: Session[];
  active: string;
  name: string;
  select: (id: string) => void;
  create: () => void;
  add: () => void;
  offline: boolean;
  settings: (section?: string) => void;
  openSearch: () => void;
}) {
  return (
    <nav aria-label="会话导航">
      <div className="navTools">
        <Button shape="circle" disabled={!!connected} aria-label="搜索会话" onClick={openSearch}>
          <Icon name="search" />
        </Button>
        <Button
          shape="circle"
          disabled={connected?.busy && !connected.requestPending}
          aria-disabled={connected?.busy}
          aria-label="新建会话"
          onClick={connected?.busy ? undefined : create}
        >
          <Icon name="plus" />
        </Button>
      </div>
      <button
        type="button"
        disabled={!!connected}
        className="mind"
        aria-current={active === "mind"}
        onClick={() => select("mind")}
      >
        <span className="avatar">
          <img src={logo} alt="" />
          <span
            className={offline ? "offline" : "online"}
            role="img"
            aria-label={offline ? "离线" : "在线"}
          />
        </span>
        <strong>{name}</strong>
      </button>
      <div className="history koto-scroll-area">
        {groups.map((group) => {
          const rows = sessions.filter((s) => s.group === group);
          return (
            rows.length > 0 && (
              <section key={group}>
                <h4>{group}</h4>
                {rows.map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    disabled={connected?.busy}
                    className="session"
                    aria-current={active === s.id}
                    onClick={() => select(s.id)}
                  >
                    <span>
                      <span>{s.title}</span>
                      <small>{s.time}</small>
                    </span>
                    <small>
                      <span>
                        {s.project.name} · {s.project.device}
                      </span>
                      <img
                        src={s.tool === "Codex" ? codex : claude}
                        alt={s.tool}
                        title={s.tool}
                        width="15"
                        height="15"
                      />
                    </small>
                  </button>
                ))}
              </section>
            )
          );
        })}
        {!sessions.length && (
          <div className="empty">
            <Icon name="messages" size="xl" />
            还没有会话
            <Button size="sm" disabled={connected?.busy} onClick={create}>
              新建会话
            </Button>
          </div>
        )}
      </div>
      <footer>
        <div className="row">
          <button disabled={!!connected} type="button" onClick={() => settings("设备")}>
            <Icon name={offline ? "wifi-off" : "laptop"} />
            <span>{offline ? "设备未连接" : (connected?.label ?? "2 台设备已连接")}</span>
          </button>
          <Button
            variant="ghost"
            shape="circle"
            disabled={connected && (!connected.canAdd || connected.busy)}
            aria-label="添加项目文件夹"
            title="添加项目文件夹"
            onClick={add}
          >
            <Icon name="folder-plus" />
          </Button>
          <Button
            variant="ghost"
            shape="circle"
            aria-label="设置"
            title="设置"
            onClick={() => settings()}
          >
            <Icon name="settings" />
          </Button>
        </div>
      </footer>
    </nav>
  );
}
