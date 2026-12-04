import { useEffect, useState } from 'react';

/** Runs an async loader once and returns its value (undefined while loading). */
export function useAsync(fn) {
  const [value, setValue] = useState();
  useEffect(() => {
    let live = true;
    fn().then((v) => live && setValue(v));
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return value;
}
