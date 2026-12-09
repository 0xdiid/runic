# Reverse cache object parameter lookup

`host.data.objsWithParam(paramId, value?)` returns ordered IDs of successfully
loaded, resolved object definitions that contain the selected cache parameter.
Omitting the value finds every definition with that parameter. Supplying an
integer or string requires the same type and value; absent parameters do not
match a present zero or empty string.

The API validates a 24-bit parameter ID and an optional i32/string value. It
returns an empty list without a definition source. It includes resolved linked
and template variants: a caller still owns eligibility, inventory-option and
other game rules. `ObjType.iops` now exposes the existing native inventory-option
metadata when cache definitions are available.

The native implementation scans the cache's already memoized definition list
and returns only IDs. A content caller can discover a parameter-linked item set
with one query instead of issuing a definition RPC for every object in the
cache, then load only those matching definitions. No particular parameter,
item ID, database table or game policy is part of the implementation.

The SDK transport check covers omitted, zero and string filters. A native
in-memory source verifies ordering, absence, integer zero, empty/nonempty
strings, unsupported IDs/values and a missing source. The pack registration
probe returns an empty list for this new list API, preserving its no-cache
validation contract.

OSRS's static clue catalog is the first consumer. The
loaded revision-237 cache has 732 resolved objects carrying its chosen parameter;
that game-specific number is not a framework invariant.
