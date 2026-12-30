import { supportedModelVariants, type ModelSelection, type ModelVariant } from "@magi/chat/contracts"
import { sameModel, selectedModelOption, type ModelOption } from "@magi/client/model-options"
import type { SessionChoice } from "@magi/client/session-state"

export const resolveComposerChoice = (
  models: ReadonlyArray<ModelOption>,
  draft: { readonly model?: ModelSelection; readonly variant?: ModelVariant },
  latest?: SessionChoice,
  defaultModel?: ModelSelection,
) => {
  const choice = draft.model ? { model: draft.model, variant: draft.variant } : latest
  const model = selectedModelOption(models, choice?.model, defaultModel)
  const variant =
    model &&
    choice?.variant &&
    sameModel(model.selection, choice.model) &&
    supportedModelVariants(model.selection, model.metadata).includes(choice.variant)
      ? choice.variant
      : undefined
  return { model, variant }
}
