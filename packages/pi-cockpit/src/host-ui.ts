import { existsSync } from "node:fs";
import { join } from "node:path";
import { VERSION, getPackageDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getPiFeatureOwner } from "pi-maestro-settings-core/v1";

// Bolt 的内置命令不在 getCommands() 里，注册同名扩展还会阻止其 usage 扩展加载。
export function cockpitCommandNames(usage: string, packageDir = getPackageDir()) {
	const isBolt = existsSync(join(packageDir, "pi-bolt.txt"));
	return {
		theme: isBolt ? undefined : "theme",
		usage: isBolt && (usage === "usage" || usage === "theme") ? "cockpit-usage" : usage,
	};
}

/** No public API opens the native settings submenu. Offer the native command,
 * without executing it as an agent prompt or overwriting an existing draft.
 * In particular, never setTheme(instance): that disables host automatic sync. */
export function navigateHostThemeSettings(ctx: ExtensionContext, hostVersion: unknown = VERSION): boolean {
	if (getPiFeatureOwner(hostVersion, true) === "legacy") return false;
	if (ctx.hasUI) {
		if (ctx.ui.getEditorText() === "") ctx.ui.setEditorText("/settings");
		ctx.ui.notify("/settings → Theme (Pi owns theme selection and automatic light/dark sync)", "info");
	}
	return true;
}
