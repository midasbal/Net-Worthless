declare const brand: unique symbol;

/** A nominal type: structurally a `T`, but only constructible through the validating function that mints it. */
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };
