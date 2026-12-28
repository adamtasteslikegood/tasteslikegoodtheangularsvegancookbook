import type { Recipe } from '../recipe.types';

export function fenceResponse(
  recipe: Recipe | null,
  deleted = false,
  revision: string = crypto.randomUUID()
) {
  return Response.json({
    revision,
    deleted,
    recipe: recipe && {
      id: recipe.id,
      data: recipe,
      slug: recipe.slug ?? null,
      is_public: recipe.is_public ?? false,
      is_canonical: recipe.is_canonical ?? false,
      origin: recipe.origin ?? null,
    },
  });
}
