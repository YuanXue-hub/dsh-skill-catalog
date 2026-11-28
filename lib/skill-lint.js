/**
 * Static checks for skill documents.
 *
 * The harness feeds the model only `name` and a capped `description`
 * (`dsh-tool-skill`'s `catalogDescriptionMaxLength` defaults to 500 and
 * truncates with `...`). The model decides whether to load a skill from that
 * line alone, so a skill written with a vague description is installed but
 * never used — and nothing anywhere reports that.
 *
 * These checks are cheap, deterministic, and purely advisory: none of them
 * blocks an install. Each returns a stable `code` plus the numbers needed for
 * a message, so the browser can localize without hardcoded prose here.
 *
 * @module dsh-skill-catalog/lib/skill-lint
 */

/** The harness catalog truncates descriptions past this many characters. */
export const CATALOG_DESCRIPTION_LIMIT = 500;

/** Below this, a description cannot carry a usable trigger condition. */
const SHORT_DESCRIPTION = 40;

/** A body under this size is a heading without instructions. */
const THIN_BODY = 200;

/**
 * Words that signal a description names *when* to use the skill. Matched on
 * word boundaries so "unused" does not count as "use".
 */
const TRIGGER_PATTERN =
	/\b(?:when|whenever|use|using|used|for|before|after|if|while|asks?|needs?|wants?|requires?)\b|当|用于|适用|需要|请求|如需|如果|在.*时/i;

/** @typedef {'error' | 'warn' | 'info'} LintSeverity */
/**
 * @typedef {{ code: string, severity: LintSeverity, count?: number }} LintHint
 * @typedef {{ hints: LintHint[], catalogLine: string, descriptionLength: number, bodyLength: number }} LintResult
 */

/**
 * Check one skill document.
 *
 * @param {{ name: string, description: string, whenToUse?: string, content?: string }} skill
 * @returns {LintResult}
 */
export function lintSkill(skill) {
	const description = normalize(skill.description);
	const whenToUse = typeof skill.whenToUse === 'string' ? normalize(skill.whenToUse) : '';
	const body = typeof skill.content === 'string' ? skill.content.trim() : '';

	/** @type {LintHint[]} */
	const hints = [];

	if (description === '') {
		hints.push({ code: 'description-missing', severity: 'error' });
	} else {
		if (description.length < SHORT_DESCRIPTION) {
			hints.push({ code: 'description-short', severity: 'warn', count: description.length });
		}
		if (!TRIGGER_PATTERN.test(description) && !TRIGGER_PATTERN.test(whenToUse)) {
			hints.push({ code: 'description-no-trigger', severity: 'warn' });
		}
		if (description.length > CATALOG_DESCRIPTION_LIMIT) {
			hints.push({
				code: 'description-truncated',
				severity: 'error',
				count: description.length,
			});
		}
	}

	if (whenToUse === '') {
		hints.push({ code: 'when-to-use-missing', severity: 'info' });
	}

	if (body !== '' && body.length < THIN_BODY) {
		hints.push({ code: 'body-thin', severity: 'warn', count: body.length });
	}

	return {
		hints,
		catalogLine: `- \`${skill.name}\`: ${catalogDescription(description)}`,
		descriptionLength: description.length,
		bodyLength: body.length,
	};
}

/**
 * The description exactly as the model's catalog will carry it.
 *
 * @param {string} description
 * @returns {string}
 */
export function catalogDescription(description) {
	const normalized = normalize(description);
	return normalized.length <= CATALOG_DESCRIPTION_LIMIT
		? normalized
		: `${normalized.slice(0, CATALOG_DESCRIPTION_LIMIT - 3)}...`;
}

/**
 * Collapse whitespace the way the harness does before measuring a description.
 *
 * @param {unknown} value
 * @returns {string}
 */
function normalize(value) {
	return typeof value === 'string' ? value.replaceAll(/\s+/g, ' ').trim() : '';
}
