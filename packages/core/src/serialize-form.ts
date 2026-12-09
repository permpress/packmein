// What the serializer leaves out of form fields, editable text and token-like attributes, so that
// no route can leak a secret by forgetting to remove it (plan 5.6). Every removal is noted as
// `state-dropped`, by element or by `data-*` and never by the page's attribute name or value.

import type { LossLog } from './losses.ts'
import type { Attribute, ElementOp } from './records.ts'
import {
  isEditableAfter,
  isForgeryMetaName,
  isHiddenInputType,
  isSecretDataAttribute,
  isSecretField,
  isTypedText,
} from './rules.ts'

/** What the elements above the one being written say about its text and its options. */
export interface FormState {
  /** Inside an element whose `contenteditable` makes its text typed text. */
  editable: boolean
  /** Set when the text nodes written now are typed text that the options leave out. */
  droppedText?: 'textarea' | 'contenteditable' | 'selectedcontent'
  /** Inside a `select` that a secret `autocomplete` marks: no option keeps `selected`. */
  secretSelect: boolean
}

export const INITIAL_FORM_STATE: Readonly<FormState> = { editable: false, secretSelect: false }

/** The text of the first attribute of this name, as a parser keeps the first of two; `undefined` if absent or not text. */
function firstText(attributes: readonly Attribute[], name: string): string | undefined {
  const first = attributes.find((attribute) => attribute.name === name && !attribute.namespace)
  return typeof first?.value === 'string' ? first.value : undefined
}

function fieldFacts(attributes: readonly Attribute[]) {
  return {
    type: firstText(attributes, 'type'),
    autocomplete: firstText(attributes, 'autocomplete'),
    name: firstText(attributes, 'name'),
  }
}

/** The name an element is removed under when it is removed whole (a hidden input, a forgery-token `meta`), or `undefined`. */
export function removedWhole(op: ElementOp): string | undefined {
  if (op.name === 'input' && isHiddenInputType(firstText(op.attributes, 'type'))) return 'input'
  const metaName = op.name === 'meta' ? firstText(op.attributes, 'name') : undefined
  return metaName !== undefined && isForgeryMetaName(metaName) ? 'meta' : undefined
}

/** The state for the children of an element that is written, from the state around it. */
export function enterElement(state: FormState, op: ElementOp, formText: boolean): FormState {
  const { attributes } = op
  if (op.name === 'textarea') {
    // A textarea's text is always typed text, so its own `contenteditable` is not read.
    const next: FormState = { editable: state.editable, secretSelect: state.secretSelect }
    if (!formText || isSecretField(fieldFacts(attributes))) next.droppedText = 'textarea'
    return next
  }
  if (op.name === 'selectedcontent' && state.secretSelect) {
    // The browser mirrors the chosen option here, so it shows the choice that `selected` would.
    return { editable: state.editable, secretSelect: true, droppedText: 'selectedcontent' }
  }
  const editable = isEditableAfter(state.editable, firstText(attributes, 'contenteditable'))
  const secretSelect =
    op.name === 'select' ? isSecretField(fieldFacts(attributes)) : state.secretSelect
  const next: FormState = { editable, secretSelect }
  if (editable && !formText) next.droppedText = 'contenteditable'
  return next
}

/** True for a text node that the state removes; the removal is noted when the text is not empty. */
export function dropTextAndNote(log: LossLog, state: FormState, text: string): boolean {
  if (state.droppedText === undefined) return false
  const hasContent = /\S/.test(text)
  if (hasContent) log.note('state-dropped', state.droppedText)
  return true
}

/** Whether `input`'s `value` goes: a secret field's always, typed text unless `formText` is true. */
function dropsInputValue(attributes: readonly Attribute[], formText: boolean): boolean {
  const facts = fieldFacts(attributes)
  return isSecretField(facts) || (!formText && isTypedText(facts.type))
}

/** An empty `value` attribute: removing it loses nothing, so no loss is noted. */
const isEmptyValueAttribute = ({ name, value }: Attribute): boolean =>
  name === 'value' && value === ''

/** How a note names a removed `data-*` attribute: a page controls the real name, so the note never repeats it. */
const DATA_ATTRIBUTES_NOTE = 'data-*'

/** The name a note gives an attribute that policy drops anyway: a secret `data-*` one is not repeated. */
export const reportedName = (name: string): string =>
  isSecretDataAttribute(name) ? DATA_ATTRIBUTES_NOTE : name

/** Whether an attribute name is a secret `data-*` one; when it is, the removal is noted without the name. */
export function noteSecretDataAttribute(log: LossLog, name: string): boolean {
  if (!isSecretDataAttribute(name)) return false
  log.note('state-dropped', DATA_ATTRIBUTES_NOTE)
  return true
}

/** The attributes of an element that stay, after noting each removal. `state` is the state around the element. */
export function removeFormAttributes(
  log: LossLog,
  state: FormState,
  op: ElementOp,
  formText: boolean,
): Attribute[] {
  const removesValue = op.name === 'input' && dropsInputValue(op.attributes, formText)
  return op.attributes.filter((attribute) => {
    const { name, namespace } = attribute
    const isSecretData = isSecretDataAttribute(name)
    const isPlain = namespace === undefined
    const isRemoved =
      isSecretData ||
      (isPlain && name === 'value' && removesValue) ||
      (isPlain && name === 'selected' && op.name === 'option' && state.secretSelect)
    if (isRemoved && !isEmptyValueAttribute(attribute)) {
      log.note('state-dropped', isSecretData ? DATA_ATTRIBUTES_NOTE : op.name)
    }
    return !isRemoved
  })
}
