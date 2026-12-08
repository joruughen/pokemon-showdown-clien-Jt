/**
 * Random Royale panel
 *
 * "Crear Random Royale": a popup to configure the rules of a Random Royale lobby
 * (free-for-all, up to 8 players, multi-generation random teams), produce the
 * shareable code (`gen9randomroyale@@@...`) and send the `/royale` lobby commands.
 *
 * Royale: file added by the Random Royale fork. The server API is documented in
 * the server repo (docs/royale/CONTRACT.md, section 6).
 */

import type preact from "../js/lib/preact";
import { PS, PSRoom, type RoomID, type RoomOptions } from "./client-main";
import { PSPanelWrapper, PSRoomPanel } from "./panels";
import { BattleLog } from "./battle-log";
import { toID } from "./battle-dex";

// Rules model and code generation/parsing (pure functions)
//////////////////////////////////////////////////////////

export const ROYALE_FORMAT = 'gen9randomroyale';
export const ROYALE_ERAS = [5, 6, 7, 8, 9] as const;
export const ROYALE_GIMMICKS = ['mega', 'z', 'dynamax', 'tera'] as const;
export type RoyaleGimmick = typeof ROYALE_GIMMICKS[number];

/** Eras that provide each gimmick (CONTRACT.md section 2). */
export const GIMMICK_ERAS: Record<RoyaleGimmick, number[]> = {
	mega: [6, 7], z: [7], dynamax: [8], tera: [9],
};
const GIMMICK_NAMES: Record<RoyaleGimmick, string> = { mega: 'Mega', z: 'Z', dynamax: 'Dynamax', tera: 'Tera' };
const RULE_NAMES: Record<RoyaleGimmick, string> = { mega: 'Mega', z: 'Z', dynamax: 'Dynamax', tera: 'Tera' };

export interface RoyaleConfig {
	eras: number[];
	weights: 'equal' | 'species';
	gimmicks: Record<RoyaleGimmick, boolean>;
	mins: Record<RoyaleGimmick, number>;
	traits: boolean;
	harass: boolean;
	revenge: boolean;
	bounty: boolean;
	storm: boolean;
	stormTurn: number;
	unique: boolean;
	/** display only: the scene shows each player's trainer */
	trainers: boolean;
}

export function defaultRoyaleConfig(): RoyaleConfig {
	return {
		eras: [...ROYALE_ERAS],
		weights: 'equal',
		gimmicks: { mega: true, z: true, dynamax: true, tera: true },
		mins: { mega: 0, z: 0, dynamax: 0, tera: 0 },
		traits: true, harass: true, revenge: true, bounty: true,
		storm: true, stormTurn: 20, unique: false, trainers: false,
	};
}

export function gimmickAvailable(cfg: RoyaleConfig, gimmick: RoyaleGimmick) {
	return GIMMICK_ERAS[gimmick].some(era => cfg.eras.includes(era));
}
/** The gimmick is on and at least one selected era can provide it. */
export function gimmickActive(cfg: RoyaleConfig, gimmick: RoyaleGimmick) {
	return cfg.gimmicks[gimmick] && gimmickAvailable(cfg, gimmick);
}
export function totalMins(cfg: RoyaleConfig) {
	let total = 0;
	for (const gimmick of ROYALE_GIMMICKS) if (gimmickActive(cfg, gimmick)) total += cfg.mins[gimmick];
	return total;
}
/** Returns a Spanish error message, or null if the configuration is valid. */
export function validateRoyaleConfig(cfg: RoyaleConfig): string | null {
	if (!cfg.eras.length) return 'Elige al menos una generación.';
	const total = totalMins(cfg);
	if (total > 6) return `Los mínimos por equipo suman ${total}: el máximo es 6.`;
	if (cfg.storm && !(cfg.stormTurn >= 1 && cfg.stormTurn <= 999)) {
		return 'El turno de la tormenta debe ser un número entre 1 y 999.';
	}
	return null;
}

/** Only the differences from the defaults; the default configuration is just `gen9randomroyale`. */
export function buildRoyaleCode(cfg: RoyaleConfig): string {
	const rules: string[] = [];
	const eras = [...cfg.eras].sort();
	if (eras.join('/') !== ROYALE_ERAS.join('/')) rules.push(`!!Royale Eras = ${eras.join('/')}`);
	if (cfg.weights !== 'equal') rules.push(`!!Royale Era Weights = ${cfg.weights}`);
	const on = ROYALE_GIMMICKS.filter(g => cfg.gimmicks[g]);
	if (on.length !== ROYALE_GIMMICKS.length) {
		rules.push(`!!Royale Gimmicks = ${on.length ? on.join('/') : 'none'}`);
	}
	for (const gimmick of ROYALE_GIMMICKS) {
		if (gimmickActive(cfg, gimmick) && cfg.mins[gimmick] > 0) {
			rules.push(`Royale Min ${RULE_NAMES[gimmick]} = ${cfg.mins[gimmick]}`);
		}
	}
	if (!cfg.traits) rules.push('!Royale Era Traits');
	if (!cfg.harass) rules.push('!Royale Harass Mod');
	if (!cfg.revenge) rules.push('!Royale Revenge Mod');
	if (!cfg.bounty) rules.push('!Royale Bounty Mod');
	if (!cfg.storm) rules.push('!!Royale Storm = 0');
	else if (cfg.stormTurn !== 20) rules.push(`!!Royale Storm = ${cfg.stormTurn}`);
	if (cfg.unique) rules.push('Royale Unique Species');
	if (cfg.trainers) rules.push('Royale Trainers');
	return rules.length ? `${ROYALE_FORMAT}@@@${rules.join(',')}` : ROYALE_FORMAT;
}

function ruleId(text: string) {
	return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Parses a shareable code back into a configuration. Returns a Spanish error message on failure. */
export function parseRoyaleCode(input: string): RoyaleConfig | string {
	const text = input.trim();
	if (!text) return 'Pega un código primero.';
	const at = text.indexOf('@@@');
	const format = ruleId(at < 0 ? text : text.slice(0, at));
	if (format !== ROYALE_FORMAT) return 'Ese código no es de Random Royale: debe empezar por gen9randomroyale.';
	const cfg = defaultRoyaleConfig();
	if (at < 0) return cfg;
	const list = text.slice(at + 3).split(',').map(rule => rule.trim()).filter(Boolean);
	for (const raw of list) {
		const removed = raw.startsWith('!');
		const body = raw.replace(/^!+/, '').trim();
		const eq = body.indexOf('=');
		const id = ruleId(eq < 0 ? body : body.slice(0, eq));
		const value = eq < 0 ? '' : body.slice(eq + 1).trim();
		const num = Number(value);
		switch (id) {
		case 'playercount': break; // the lobby sets it
		case 'royaleeras': {
			const eras = value.split('/').map(Number);
			if (!eras.length || eras.some(era => !ROYALE_ERAS.includes(era as 5))) return `Generaciones no válidas: "${value}".`;
			cfg.eras = [];
			for (const era of eras) if (!cfg.eras.includes(era)) cfg.eras.push(era);
			cfg.eras.sort();
			break;
		}
		case 'royaleeraweights':
			if (value !== 'equal' && value !== 'species') return `Probabilidad no válida: "${value}".`;
			cfg.weights = value;
			break;
		case 'royalegimmicks': {
			for (const g of ROYALE_GIMMICKS) cfg.gimmicks[g] = false;
			if (ruleId(value) === 'none') break;
			for (const part of value.split('/')) {
				const g = ruleId(part) as RoyaleGimmick;
				if (!ROYALE_GIMMICKS.includes(g)) return `Mecánica no válida: "${part}".`;
				cfg.gimmicks[g] = true;
			}
			break;
		}
		case 'royaleminmega': case 'royaleminz': case 'royalemindynamax': case 'royalemintera': {
			const g = id.slice('royalemin'.length) as RoyaleGimmick;
			if (!ROYALE_GIMMICKS.includes(g)) return `Regla desconocida: "${raw}".`;
			if (!Number.isInteger(num) || num < 0 || num > 6) return `El mínimo de ${GIMMICK_NAMES[g]} debe estar entre 0 y 6.`;
			cfg.mins[g] = num;
			break;
		}
		case 'royaleeratraits': cfg.traits = !removed; break;
		case 'royaleharassmod': cfg.harass = !removed; break;
		case 'royalerevengemod': cfg.revenge = !removed; break;
		case 'royalebountymod': cfg.bounty = !removed; break;
		case 'royaleuniquespecies': cfg.unique = !removed; break;
		case 'royaletrainers': cfg.trainers = !removed; break;
		case 'royalestorm':
			if (!Number.isInteger(num) || num < 0 || num > 999) return `Tormenta no válida: "${value}".`;
			cfg.storm = num > 0;
			if (num > 0) cfg.stormTurn = num;
			break;
		default:
			return `Regla desconocida: "${raw}".`;
		}
	}
	return validateRoyaleConfig(cfg) || cfg;
}

// Panel
//////////

class RoyaleCreateRoom extends PSRoom {
	override readonly classType: string = 'royalecreate';
	/** Opened from a waiting room (`/royalepanel <battle> <code>`): the rules go to that battle, nobody is challenged */
	battleRoom: RoomID | null = null;
	/** Rules to start from (the challenge form's or the waiting room's) */
	initialCode = '';
	constructor(options: RoomOptions) {
		super(options);
		const args = options.args || {};
		if (typeof args.battle === 'string') this.battleRoom = args.battle as RoomID;
		if (typeof args.code === 'string') this.initialCode = args.code;
	}
}

/**
 * A hover/focus tooltip bubble. It is one fixed-position element on the page (`.rr-tip-bubble`), placed next to
 * the hovered element and kept inside the window, so the panel's scroll box never cuts it.
 */
let tipBubble: HTMLDivElement | null = null;
let tipTimer: ReturnType<typeof setTimeout> | null = null;
function showTip(target: HTMLElement) {
	const text = target.dataset.tip;
	if (!text) return;
	if (tipTimer) clearTimeout(tipTimer);
	tipTimer = setTimeout(() => {
		if (!target.isConnected) return;
		if (!tipBubble) {
			tipBubble = document.createElement('div');
			tipBubble.className = 'rr-tip-bubble';
			tipBubble.setAttribute('role', 'tooltip');
			document.body.appendChild(tipBubble);
		}
		const bubble = tipBubble;
		bubble.textContent = text;
		bubble.style.display = 'block';
		const rect = target.getBoundingClientRect();
		const left = Math.max(8, Math.min(rect.left, window.innerWidth - bubble.offsetWidth - 8));
		let top = rect.top - bubble.offsetHeight - 6;
		if (top < 8) top = rect.bottom + 6;
		bubble.style.left = `${left}px`;
		bubble.style.top = `${top}px`;
	}, 250);
}
export function hideTip() {
	if (tipTimer) clearTimeout(tipTimer);
	tipTimer = null;
	if (tipBubble) tipBubble.style.display = 'none';
}
function Tip(props: { text: string, align?: 'start' | 'end', block?: boolean, children?: preact.ComponentChildren }) {
	const cls = `rr-tip${props.block ? ' rr-tip-block' : ''}`;
	const show = (ev: Event) => showTip(ev.currentTarget as HTMLElement);
	return <span
		class={cls} data-tip={props.text}
		onMouseEnter={show} onMouseLeave={hideTip} onFocusCapture={show} onBlurCapture={hideTip}
	>
		{props.children}
	</span>;
}

const ERA_GIMMICK_CAPTION: Record<number, string> = { 5: '—', 6: 'Mega', 7: 'Mega/Z', 8: 'Dynamax', 9: 'Tera' };
const ERA_TIPS: Record<number, string> = {
	5: 'Pokémon de la era Gen 5, con los tipos y estadísticas de aquella época. Sin mecánica especial.',
	6: 'Pokémon de la era Gen 6. Pueden traer Megaevolución.',
	7: 'Pokémon de la era Gen 7. Pueden traer Megaevolución o movimiento Z.',
	8: 'Pokémon de la era Gen 8. Pueden traer Dynamax (y Gigamax).',
	9: 'Pokémon de la era Gen 9. Pueden traer Teracristalización.',
};
const GIMMICK_TIPS: Record<RoyaleGimmick, string> = {
	mega: 'Permite la Megaevolución (Pokémon de las eras 6 y 7 con su megapiedra).',
	z: 'Permite los movimientos Z (Pokémon de la era 7 con su cristal Z).',
	dynamax: 'Permite Dynamax y Gigamax (Pokémon de la era 8).',
	tera: 'Permite la Teracristalización (Pokémon de la era 9).',
};
const MIN_TIP = 'Cuántos Pokémon de cada equipo traerán esta mecánica como mínimo (0 a 6). Entre todas las mecánicas, el total no puede pasar de 6.';
type RuleKey = 'traits' | 'harass' | 'revenge' | 'bounty' | 'storm' | 'unique' | 'trainers';
const RULE_INFO: { key: RuleKey, label: string, tip: string, recommended: boolean }[] = [
	{
		key: 'traits', label: 'Rasgos de era', recommended: true,
		tip: 'Cada Pokémon usa los tipos y estadísticas base de su era (por ejemplo, un Pokémon de Gen 5 no es de tipo Hada).',
	},
	{
		key: 'harass', label: 'Acoso', recommended: true,
		tip: 'Si varios jugadores golpean al mismo Pokémon en un turno, cada atacante extra hace menos daño (100/75/50/35 %).',
	},
	{
		key: 'revenge', label: 'Venganza', recommended: true,
		tip: 'Atacar a quien te atacó este turno o el anterior hace un 25 % más de daño (no se acumula).',
	},
	{
		key: 'bounty', label: 'Remate', recommended: true,
		tip: 'Quien debilita a un Pokémon de otro jugador y sigue en pie recupera un cuarto de su PS máximos.',
	},
	{
		key: 'storm', label: 'Tormenta', recommended: true,
		tip: 'A partir del turno indicado, todos los Pokémon activos pierden PS al final de cada turno, cada vez más. Evita partidas eternas.',
	},
	{
		key: 'unique', label: 'Especies únicas', recommended: false,
		tip: 'Ninguna especie se repite entre los equipos de la partida: cada Pokémon aparece como mucho una vez.',
	},
	{
		key: 'trainers', label: 'Entrenadores', recommended: false,
		tip: 'Muestra el entrenador de cada jugador junto a su Pokémon, como en el todos contra todos normal. ' +
			'La escena es más ancha: si no cabe, se desplaza en horizontal.',
	},
];

class RoyaleCreatePanel extends PSRoomPanel<RoyaleCreateRoom> {
	static readonly id = 'royale-create';
	static readonly routes = ['royale-create'];
	static readonly Model = RoyaleCreateRoom;
	static readonly location = 'modal-popup';
	static readonly noURL = true;
	static readonly title = 'Crear Random Royale';

	cfg = defaultRoyaleConfig();
	pasteText = '';
	pasteError = '';
	presetName = '';
	copied = false;
	/** Who to challenge; starts as the other user when the panel is opened from a DM. */
	rival: string | null = null;
	loadedInitialCode = false;
	override componentWillUnmount() {
		hideTip();
		super.componentWillUnmount();
	}
	/** Sends the rules to the waiting room (only its leader can change them; the server checks) */
	applyToBattle = () => {
		const battle = this.props.room.battleRoom;
		if (!battle || validateRoyaleConfig(this.cfg)) return;
		PS.send(`/royale setrules ${buildRoyaleCode(this.cfg)}`, battle);
		this.close();
	};

	/** The chat room that receives the `/royale` commands. */
	targetRoom(): RoomID {
		let parent = this.props.room.getParent();
		if (parent && PS.isPopup(parent)) parent = parent.getParent();
		return parent?.type === 'chat' && !parent.id.startsWith('dm-') ? parent.id : 'lobby' as RoomID;
	}
	sendRoyale(command: string) {
		const roomid = this.targetRoom();
		if (!PS.rooms[roomid]) PS.join(roomid);
		PS.send(`/royale ${command}`, roomid);
		return roomid;
	}
	update(change: (cfg: RoyaleConfig) => void) {
		change(this.cfg);
		this.copied = false;
		this.forceUpdate();
	}
	toggleEra = (era: number) => this.update(cfg => {
		cfg.eras = cfg.eras.includes(era) ? cfg.eras.filter(e => e !== era) : [...cfg.eras, era].sort();
	});
	setMin(gimmick: RoyaleGimmick, delta: number) {
		this.update(cfg => {
			cfg.mins[gimmick] = Math.max(0, Math.min(6, cfg.mins[gimmick] + delta));
		});
	}
	defaultRival() {
		let parent = this.props.room.getParent();
		if (parent && PS.isPopup(parent)) parent = parent.getParent();
		return (parent as { pmTarget?: string | null } | null)?.pmTarget || '';
	}
	/** Opens the usual challenge form with these rules; the battle has 8 slots and the challenger can start early. */
	challenge = () => {
		const rival = toID(this.rival || '');
		if (validateRoyaleConfig(this.cfg) || !rival) return;
		PS.join(`challenge-${rival}` as RoomID, { args: { format: BattleLog.formatId(buildRoyaleCode(this.cfg)) } });
		hideTip();
		this.close();
	};
	copyCode = () => {
		const code = buildRoyaleCode(this.cfg);
		const done = () => {
			this.copied = true;
			this.forceUpdate();
			setTimeout(() => {
				this.copied = false;
				this.forceUpdate();
			}, 1500);
		};
		if (navigator.clipboard?.writeText) {
			void navigator.clipboard.writeText(code).then(done, () => this.selectCode());
		} else {
			this.selectCode();
		}
	};
	selectCode() {
		const input = this.base?.querySelector<HTMLInputElement>('.rr-code');
		input?.select();
		try {
			document.execCommand('copy');
		} catch {}
	}
	applyPaste = () => {
		const result = parseRoyaleCode(this.pasteText);
		if (typeof result === 'string') {
			this.pasteError = result;
		} else {
			this.cfg = result;
			this.pasteError = '';
			this.pasteText = '';
		}
		this.forceUpdate();
	};
	savePreset = () => {
		const name = this.presetName.replace(/[,]/g, ' ').trim();
		if (!name || validateRoyaleConfig(this.cfg)) return;
		this.sendRoyale(`save ${name}, ${buildRoyaleCode(this.cfg)}`);
		this.presetName = '';
		this.close();
	};
	showPresets = () => {
		this.sendRoyale('presets');
		this.close();
	};

	renderEras() {
		return <div class="rr-section">
			<h4>Generaciones</h4>
			<div class="rr-chips">
				{ROYALE_ERAS.map(era => <Tip text={ERA_TIPS[era]} align={era >= 8 ? 'end' : undefined}>
					<label class={`rr-chip${this.cfg.eras.includes(era) ? ' on' : ''}`}>
						<input
							type="checkbox" checked={this.cfg.eras.includes(era)} onChange={() => this.toggleEra(era)}
							aria-label={`Generación ${era}`}
						/>
						<strong>Gen {era}</strong>
						<small>{ERA_GIMMICK_CAPTION[era]}</small>
					</label>
				</Tip>)}
			</div>
			<p class="rr-sub">Probabilidad de cada generación</p>
			<div class="rr-seg" role="radiogroup" aria-label="Probabilidad de cada generación">
				<Tip text="Cada generación elegida tiene las mismas posibilidades de salir en cada hueco del equipo.">
					<label class={this.cfg.weights === 'equal' ? 'on' : ''}>
						<input
							type="radio" name="rr-weights" checked={this.cfg.weights === 'equal'}
							onChange={() => this.update(cfg => { cfg.weights = 'equal'; })}
						/> Igual
					</label>
				</Tip>
				<Tip
					text="Las generaciones con más especies salen más a menudo (en proporción al número de especies de cada una)."
					align="end"
				>
					<label class={this.cfg.weights === 'species' ? 'on' : ''}>
						<input
							type="radio" name="rr-weights" checked={this.cfg.weights === 'species'}
							onChange={() => this.update(cfg => { cfg.weights = 'species'; })}
						/> Según nº de especies
					</label>
				</Tip>
			</div>
		</div>;
	}

	renderGimmicks() {
		const cfg = this.cfg;
		return <div class="rr-section">
			<h4>Mecánicas</h4>
			<div class="rr-gimmicks">
				{ROYALE_GIMMICKS.map(gimmick => {
					const available = gimmickAvailable(cfg, gimmick);
					const active = gimmickActive(cfg, gimmick);
					return <div class={`rr-gimmick${active ? '' : ' off'}`}>
						<Tip text={available ? GIMMICK_TIPS[gimmick] : `${GIMMICK_TIPS[gimmick]} No disponible con las generaciones elegidas.`}>
							<label class="checkbox">
								<input
									type="checkbox" checked={cfg.gimmicks[gimmick]} disabled={!available}
									onChange={() => this.update(c => { c.gimmicks[gimmick] = !c.gimmicks[gimmick]; })}
								/> <strong>{GIMMICK_NAMES[gimmick]}</strong>
							</label>
						</Tip>
						<Tip text={MIN_TIP} align="end">
							<span class="rr-stepper" role="group" aria-label={`Mínimo de ${GIMMICK_NAMES[gimmick]} por equipo`}>
								<small>mín.</small>
								<button
									class="button" type="button" disabled={!active || cfg.mins[gimmick] <= 0}
									onClick={() => this.setMin(gimmick, -1)} aria-label="Menos"
								>&minus;</button>
								<output>{active ? cfg.mins[gimmick] : 0}</output>
								<button
									class="button" type="button" disabled={!active || cfg.mins[gimmick] >= 6}
									onClick={() => this.setMin(gimmick, 1)} aria-label="Más"
								>+</button>
							</span>
						</Tip>
					</div>;
				})}
			</div>
		</div>;
	}

	renderRules() {
		const cfg = this.cfg;
		return <div class="rr-section">
			<h4>Reglas</h4>
			<div class="rr-rules">
				{RULE_INFO.map(rule => <div class="rr-rule">
					<Tip text={rule.tip} align={['unique', 'bounty', 'trainers'].includes(rule.key) ? 'end' : undefined}>
						<label class="checkbox">
							<input
								type="checkbox" checked={cfg[rule.key]}
								onChange={() => this.update(c => { c[rule.key] = !c[rule.key]; })}
							/> {rule.label}
						</label>
					</Tip>
					{rule.recommended && <span class="rr-badge">Recomendado</span>}
					{rule.key === 'storm' && cfg.storm && <Tip text="Turno en el que empieza la tormenta (por defecto, 20)." align="end">
						<span class="rr-turn">
							desde el turno <input
								type="number" min={1} max={999} value={cfg.stormTurn} aria-label="Turno de inicio de la tormenta"
								onInput={(ev: Event) => this.update(c => {
									c.stormTurn = Math.floor(Number((ev.currentTarget as HTMLInputElement).value)) || 0;
								})}
							/>
						</span>
					</Tip>}
				</div>)}
			</div>
		</div>;
	}

	renderShare(code: string) {
		return <div class="rr-section">
			<h4>Código para compartir</h4>
			<div class="rr-row">
				<Tip text="Este código describe todas las reglas elegidas. Pásalo a otros para que creen la misma partida." block>
					<input class="textbox rr-code" type="text" readOnly value={code} aria-label="Código para compartir" />
				</Tip>
				<button class="button" type="button" onClick={this.copyCode}>
					<i class={`fa ${this.copied ? 'fa-check' : 'fa-clipboard'}`} aria-hidden></i> {this.copied ? 'Copiado' : 'Copiar'}
				</button>
			</div>
			<div class="rr-row">
				<Tip text="Pega un código de Random Royale y el formulario se rellenará con sus reglas." block>
					<input
						class="textbox" type="text" placeholder="Pegar código…" value={this.pasteText}
						aria-label="Pegar código"
						onInput={(ev: Event) => {
							this.pasteText = (ev.currentTarget as HTMLInputElement).value;
							this.pasteError = '';
							this.forceUpdate();
						}}
						onKeyDown={(ev: KeyboardEvent) => { if (ev.key === 'Enter') this.applyPaste(); }}
					/>
				</Tip>
				<button class="button" type="button" onClick={this.applyPaste} disabled={!this.pasteText.trim()}>Aplicar</button>
			</div>
			{this.pasteError && <p class="rr-error" role="alert">
				<i class="fa fa-exclamation-triangle" aria-hidden></i> {this.pasteError}
			</p>}
			<div class="rr-row">
				<Tip text="Guarda estas reglas con un nombre para reutilizarlas más tarde (máximo 20 presets)." block>
					<input
						class="textbox" type="text" placeholder="Nombre del preset" value={this.presetName} maxLength={30}
						aria-label="Nombre del preset"
						onInput={(ev: Event) => {
							this.presetName = (ev.currentTarget as HTMLInputElement).value;
							this.forceUpdate();
						}}
					/>
				</Tip>
				<button class="button" type="button" onClick={this.savePreset} disabled={!this.presetName.trim()}>Guardar como…</button>
			</div>
			<p class="rr-row rr-links">
				<Tip text="Muestra en el chat tus presets guardados, con un botón para cargar cada uno.">
					<button class="button" type="button" onClick={this.showPresets}>
						<i class="fa fa-list" aria-hidden></i> Mis presets
					</button>
				</Tip>
			</p>
		</div>;
	}

	override render() {
		const room = this.props.room;
		if (!this.loadedInitialCode) {
			this.loadedInitialCode = true;
			const parsed = room.initialCode ? parseRoyaleCode(room.initialCode) : null;
			if (parsed && typeof parsed !== 'string') this.cfg = parsed;
		}
		const error = validateRoyaleConfig(this.cfg);
		const code = buildRoyaleCode(this.cfg);
		if (this.rival === null) this.rival = this.defaultRival();
		const rival = this.rival;
		const battle = room.battleRoom;
		return <PSPanelWrapper room={room} width={600}><div class="pad rr-panel">
			<h3><i class="fa fa-users" aria-hidden></i> {battle ? 'Reglas de la sala de espera' : 'Crear Random Royale'}</h3>
			<p class="rr-intro">
				{battle ? 'Cambia las reglas antes de empezar; los jugadores que ya entraron se quedan.' : <>
					Todos contra todos, hasta 8 jugadores, con equipos de varias generaciones.
					Retas a alguien, invitas al resto y empiezas cuando quieras.
				</>}
			</p>
			{this.renderEras()}
			{this.renderGimmicks()}
			{this.renderRules()}
			{this.renderShare(code)}
			{error && <p class="rr-error" role="alert"><i class="fa fa-exclamation-triangle" aria-hidden></i> {error}</p>}
			{battle ? <div class="rr-actions">
				<button class="button rr-main" type="button" onClick={this.applyToBattle} disabled={!!error}>
					<strong>Aplicar a la sala de espera</strong>
				</button>
				<button class="button" type="button" data-cmd="/close">Cancelar</button>
			</div> : <div class="rr-actions">
				<Tip
					text={'Abre el reto con estas reglas. La batalla tiene 8 puestos: invita al resto con ' +
						'«Add Player» y empieza cuando quieras con 2 o más jugadores.'}
					block
				>
					<input
						class="textbox" type="text" placeholder="Usuario a retar" value={rival} maxLength={18}
						aria-label="Usuario a retar"
						onInput={(ev: Event) => {
							this.rival = (ev.currentTarget as HTMLInputElement).value;
							this.forceUpdate();
						}}
						onKeyDown={(ev: KeyboardEvent) => {
							if (ev.key === 'Enter') this.challenge();
						}}
					/>
				</Tip>
				<button class="button rr-main" type="button" onClick={this.challenge} disabled={!!error || !toID(rival)}>
					<strong>Retar</strong>
				</button>
				<button class="button" type="button" data-cmd="/close">Cancelar</button>
			</div>}
		</div></PSPanelWrapper>;
	}
}

PS.addRoomType(RoyaleCreatePanel);
