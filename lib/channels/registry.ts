// 可插拔外部通知渠道注册表：
// 主系统只通过本文件访问外部通知子模块，不直接 import 具体平台实现。
// 后续新增飞书、钉钉、Slack、企微等平台时，只需在 modules/notify-<name>/ 下实现
// NotifyChannelPlugin 并在此处 registerChannelPlugin(...) 一行挂载即可。
import { telegramChannelPlugin } from "../../modules/notify-telegram/index.ts";
import type { NotifyChannelPlugin } from "./types.ts";

const plugins = new Map<string, NotifyChannelPlugin>();

export function registerChannelPlugin(plugin: NotifyChannelPlugin) {
  plugins.set(plugin.name, plugin);
}

export function getChannelPlugin(name: string): NotifyChannelPlugin | undefined {
  return plugins.get(name);
}

export function listChannelPlugins(): NotifyChannelPlugin[] {
  return [...plugins.values()];
}

export function enabledChannelPlugins(): NotifyChannelPlugin[] {
  return listChannelPlugins().filter((p) => p.enabled());
}

// 挂载已安装的外部通知子模块
registerChannelPlugin(telegramChannelPlugin);
