import { Preview } from "./controls";
import { versions } from "./library";
import { Mascot } from "./mascot";
import { Chevron, download, Footer, Nav, Shot } from "./product";

function Actions() {
  return (
    <div className="actions">
      <a href={download}>下载 macOS 版</a>
      <a href="/docs/install/">
        快速开始
        <Chevron />
      </a>
    </div>
  );
}
function Feature({ tag, title, body, link, children }) {
  return (
    <section className="feature">
      <div>
        <h2>{title}</h2>
        <p>{body}</p>
        <a href={"/docs/" + link + "/"}>
          {tag}指南
          <Chevron />
        </a>
      </div>
      <div className="stage">{children}</div>
    </section>
  );
}
export default function Home() {
  return (
    <>
      <Nav />
      <main className="site">
        <section className="hero">
          <div className="intro">
            <Mascot />
            <div className="pitch">
              <a className="release" href="/changelog/">
                Koto {versions[0]}
                <span>
                  了解新功能
                  <Chevron />
                </span>
              </a>
              <h1>
                一个助理，<span>连接你的所有设备。</span>
              </h1>
              <p>One mind across all your machines.</p>
              <Actions />
            </div>
          </div>
        </section>
        <div className="showcase">
          <Shot />
        </div>
        <div id="features">
          <Feature
            tag="编码工作台"
            title="原生工具，统一界面。"
            body="Koto 为 Codex、Claude Code 等命令行工具提供图形界面。你可以在一个窗口里管理会话、审阅改动。每个智能体仍按自己的方式规划任务、调用工具和编写代码。"
            link="agents"
          >
            <Preview label="编码工具设置">
              <Shot type="tools" />
            </Preview>
          </Feature>
          <Feature
            tag="个人助理"
            title="一个助理，看全局。"
            body="接入你自己的 Hermes，助理就能跨设备查阅已授权的项目会话和变更摘要。即使客户端和服务端分在两台电脑上，你也能直接问「相册搜索可以发布了吗？」"
            link="assistant"
          >
            <Preview label="个人助理汇总跨设备项目进度">
              <Shot type="assistant" />
            </Preview>
          </Feature>
          <Feature
            tag="跨设备协作"
            title="换台电脑，接着做。"
            body="在另一台 Mac 上打开原来的会话，查看变更、确认操作。代码仍在原来的设备上运行。"
            link="handoff"
          >
            <Shot type="approval" />
          </Feature>
          <section className="mobile-note">
            <h2>出门也能跟进。</h2>
            <p>收到完成通知后，在 iPhone 上查看变更，直接回复智能体。</p>
            <a href="/docs/mobile/">
              了解如何用手机跟进工作
              <Chevron />
            </a>
          </section>
          <Feature
            tag="自建 Hub"
            title="把设备连在一起。"
            body="在自己的服务器上部署常驻 Hub，逐台配对。即使没有配置助理，也能跨设备继续开发。"
            link="hub"
          >
            <div className="network">
              <b>Mac mini</b>
              <i />
              <div>
                <img width="65" src="/mascot.svg" alt="" />
                Hub
              </div>
              <i />
              <b>iPhone</b>
            </div>
          </Feature>
        </div>
        <section className="end">
          <img width="90" src="/mascot.svg" alt="" />
          <h2>从你的 Mac 开始。</h2>
          <Actions />
          <p>
            适用于 Apple Silicon 机型。跨设备使用需要 <a href="/docs/hub/">自建 Hub</a>。
          </p>
        </section>
      </main>
      <Footer />
    </>
  );
}
