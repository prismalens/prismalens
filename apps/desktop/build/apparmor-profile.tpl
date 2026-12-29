abi <abi/4.0>,
include <tunables/global>

profile prismalens-app "/opt/${sanitizedProductName}/${executable}" flags=(unconfined) {
  userns,

  include if exists <local/prismalens-app>
}
