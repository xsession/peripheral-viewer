/*
 * Plotting of registers and fields in the plot panel of the debug tracker. Samples are pushed each time a
 * peripheral is read (every stop, or a refresh). Enumerated fields are plotted by their enumeration names.
 */
import * as vscode from 'vscode';
import { PlotClient } from 'debug-tracker-vscode';
import * as manifest from './manifest';
import { NumberFormat } from './common';
import { BaseNode, PeripheralBaseNode } from './views/nodes/basenode';

/** Registers and fields: the nodes that have a value of their own */
export interface PlottableNode {
    getPlotValue(): number | string | undefined;
    getPlotBits(): number;
}

function isPlottable(node: unknown): node is PeripheralBaseNode & PlottableNode {
    return !!node && typeof (node as PlottableNode).getPlotValue === 'function';
}

const FORMATS: { [k: number]: 'auto' | 'hex' | 'dec' | 'bin' } = {
    [NumberFormat.Auto]: 'auto',
    [NumberFormat.Hexadecimal]: 'hex',
    [NumberFormat.Decimal]: 'dec',
    [NumberFormat.Binary]: 'bin'
};

/** The format of the view's global setting, for items set to Auto */
export function defaultNumberFormat(): NumberFormat {
    const v = vscode.workspace.getConfiguration(manifest.PACKAGE_NAME).get<string>(manifest.CONFIG_DEFAULT_FORMAT, 'auto');
    switch (v) {
        case 'hex': return NumberFormat.Hexadecimal;
        case 'dec': return NumberFormat.Decimal;
        case 'bin': return NumberFormat.Binary;
        default: return NumberFormat.Auto;
    }
}

export class Plotter {
    public static readonly client = new PlotClient('peripheral-viewer');

    /** PERIPHERAL.CLUSTER.REGISTER.FIELD */
    public static pathOf(node: BaseNode): string {
        const names: string[] = [];
        for (let n: BaseNode | undefined = node; n; n = n.getParent()) {
            const name = (n as PeripheralBaseNode).name;
            if (name === undefined) {
                break;          // the session tree above the peripherals
            }
            names.unshift(name);
        }
        return names.join('.');
    }

    /** Plots a register or field; on a peripheral or cluster, every readable register in it. */
    public static async plot(node: PeripheralBaseNode): Promise<void> {
        const targets: (PeripheralBaseNode & PlottableNode)[] = [];
        const collect = async (n: PeripheralBaseNode, top: boolean) => {
            if (isPlottable(n)) {
                if (n.getPlotValue() !== undefined && (top || !(n.getParent() && isPlottable(n.getParent())))) {
                    targets.push(n);
                }
                if (!top) {
                    return;       // under a peripheral: registers only, not each of their fields
                }
            }
            if (!isPlottable(n) || !top) {
                for (const c of await n.getChildren()) {
                    await collect(c, false);
                }
            }
        };
        await collect(node, true);
        if (!targets.length) {
            vscode.window.showInformationMessage('Peripherals: nothing readable to plot here');
            return;
        }
        if (targets.length > 24) {
            const ok = await vscode.window.showWarningMessage(`Plot all ${targets.length} registers of ${Plotter.pathOf(node)}?`, 'Plot all');
            if (ok !== 'Plot all') {
                return;
            }
        }
        await Plotter.client.plot(targets.map((n) => ({
            id: Plotter.pathOf(n),
            label: Plotter.pathOf(n),
            detail: 'Peripherals',
            bits: n.getPlotBits(),
            format: FORMATS[n.format] ?? 'auto',
            value: n.getPlotValue()
        })));
        // Keep the peripheral read on every stop even when it is collapsed
        node.getPeripheral()?.updateData();
    }

    /** True when a series of this peripheral is in the plot panel. */
    public static wants(peripheral: PeripheralBaseNode): boolean {
        if (!Plotter.client.hasActive || !peripheral.name) {
            return false;
        }
        return Plotter.client.isPlotted(peripheral.name) || Plotter.activeUnder(peripheral.name).length > 0;
    }

    private static activeUnder(prefix: string): string[] {
        return Plotter.client.plottedIds().filter((id) => id.startsWith(prefix + '.'));
    }

    /** Pushes the values of the plotted registers and fields of a peripheral that was just read. */
    public static sample(peripheral: PeripheralBaseNode): void {
        if (!Plotter.wants(peripheral) || !peripheral.name) {
            return;
        }
        const samples: { id: string; value: unknown }[] = [];
        const t = Date.now();
        for (const path of Plotter.activeUnder(peripheral.name)) {
            const node = peripheral.findByPath(path.split('.').slice(1));
            if (isPlottable(node)) {
                const value = node.getPlotValue();
                if (value !== undefined) {
                    samples.push({ id: path, value });
                }
            }
        }
        if (samples.length) {
            Plotter.client.push(samples.map((s) => ({ ...s, t })));
        }
    }
}
