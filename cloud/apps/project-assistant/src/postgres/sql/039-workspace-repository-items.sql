ALTER TABLE project_assistant.projects
  ADD COLUMN repository_items jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(repository_items) = 'array');

CREATE OR REPLACE FUNCTION project_assistant.punycode_to_ascii(raw_host text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  dotted text;
  labels text[];
  out_labels text[] := '{}'::text[];
  lbl_idx integer;
  lbl text;
  lbl_len integer;
  cps integer[];
  basic text;
  has_non_ascii boolean;
  i integer;
  ch text;
  cp integer;
  b bigint;
  h bigint;
  n bigint;
  delta bigint;
  bias bigint;
  m bigint;
  q bigint;
  k bigint;
  t bigint;
  d integer;
  first_time boolean;
  adapt_delta bigint;
  adapt_k bigint;
  encoded text;
BEGIN
  IF raw_host = '' THEN
    RETURN '';
  END IF;
  IF left(raw_host, 1) = '[' THEN
    RETURN lower(raw_host);
  END IF;

  dotted := translate(raw_host, chr(12290) || chr(65294) || chr(65377), '...');
  labels := string_to_array(dotted, '.');

  FOR lbl_idx IN 1..cardinality(labels) LOOP
    lbl := lower(normalize(labels[lbl_idx], NFKC));
    lbl_len := char_length(lbl);
    IF lbl_len = 0 THEN
      out_labels := array_append(out_labels, '');
      CONTINUE;
    END IF;

    cps := '{}'::integer[];
    basic := '';
    has_non_ascii := false;
    FOR i IN 1..lbl_len LOOP
      ch := substr(lbl, i, 1);
      cp := ascii(ch);
      cps := array_append(cps, cp);
      IF cp < 128 THEN
        basic := basic || ch;
      ELSE
        has_non_ascii := true;
      END IF;
    END LOOP;

    IF NOT has_non_ascii THEN
      out_labels := array_append(out_labels, lbl);
      CONTINUE;
    END IF;

    b := char_length(basic);
    IF b > 0 THEN
      encoded := basic || '-';
    ELSE
      encoded := '';
    END IF;
    n := 128;
    delta := 0;
    bias := 72;
    h := b;

    WHILE h < lbl_len LOOP
      m := 2147483647;
      FOR i IN 1..lbl_len LOOP
        IF cps[i] >= n AND cps[i] < m THEN
          m := cps[i];
        END IF;
      END LOOP;

      delta := delta + (m - n) * (h + 1);
      n := m;

      FOR i IN 1..lbl_len LOOP
        IF cps[i] < n THEN
          delta := delta + 1;
        ELSIF cps[i] = n THEN
          q := delta;
          k := 36;
          LOOP
            IF k <= bias THEN
              t := 1;
            ELSIF k >= bias + 26 THEN
              t := 26;
            ELSE
              t := k - bias;
            END IF;
            EXIT WHEN q < t;
            d := (t + ((q - t) % (36 - t)))::integer;
            IF d < 26 THEN
              encoded := encoded || chr(97 + d);
            ELSE
              encoded := encoded || chr(22 + d);
            END IF;
            q := (q - t) / (36 - t);
            k := k + 36;
          END LOOP;

          d := q::integer;
          IF d < 26 THEN
            encoded := encoded || chr(97 + d);
          ELSE
            encoded := encoded || chr(22 + d);
          END IF;

          first_time := (h = b);
          IF first_time THEN
            adapt_delta := delta / 700;
          ELSE
            adapt_delta := delta / 2;
          END IF;
          adapt_delta := adapt_delta + (adapt_delta / (h + 1));
          adapt_k := 0;
          WHILE adapt_delta > 455 LOOP
            adapt_delta := adapt_delta / 35;
            adapt_k := adapt_k + 36;
          END LOOP;
          bias := adapt_k + ((36 * adapt_delta) / (adapt_delta + 38));

          delta := 0;
          h := h + 1;
        END IF;
      END LOOP;

      delta := delta + 1;
      n := n + 1;
    END LOOP;

    out_labels := array_append(out_labels, 'xn--' || encoded);
  END LOOP;

  RETURN array_to_string(out_labels, '.');
END;
$$;

CREATE OR REPLACE FUNCTION project_assistant.normalize_url_pathname(raw_path text, is_special boolean)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  cleaned text;
  segs text[];
  seg_count integer;
  out_segs text[] := '{}'::text[];
  i integer;
  seg text;
  low text;
  is_last boolean;
  enc_seg text;
  c_idx integer;
  ch text;
  cp integer;
BEGIN
  IF raw_path = '' THEN
    IF is_special THEN
      RETURN '/';
    END IF;
    RETURN '';
  END IF;

  IF is_special THEN
    cleaned := replace(raw_path, '\', '/');
  ELSE
    cleaned := raw_path;
  END IF;

  IF left(cleaned, 1) = '/' THEN
    cleaned := substr(cleaned, 2);
  END IF;

  IF cleaned = '' THEN
    RETURN '/';
  END IF;

  segs := string_to_array(cleaned, '/');
  seg_count := cardinality(segs);

  FOR i IN 1..seg_count LOOP
    seg := segs[i];
    low := lower(seg);
    is_last := (i = seg_count);

    IF low IN ('.', '%2e') THEN
      IF is_last THEN
        out_segs := array_append(out_segs, '');
      END IF;
    ELSIF low IN ('..', '.%2e', '%2e.', '%2e%2e') THEN
      IF cardinality(out_segs) <= 1 THEN
        out_segs := '{}'::text[];
      ELSE
        out_segs := out_segs[1 : cardinality(out_segs) - 1];
      END IF;
      IF is_last THEN
        out_segs := array_append(out_segs, '');
      END IF;
    ELSE
      enc_seg := '';
      FOR c_idx IN 1..char_length(seg) LOOP
        ch := substr(seg, c_idx, 1);
        cp := ascii(ch);
        IF cp <= 31 OR cp >= 127 OR position(ch IN ' "<>^`{}') > 0 THEN
          enc_seg := enc_seg || regexp_replace(
            upper(encode(convert_to(ch, 'UTF8'), 'hex')),
            '(..)',
            '%\1',
            'g'
          );
        ELSE
          enc_seg := enc_seg || ch;
        END IF;
      END LOOP;
      out_segs := array_append(out_segs, enc_seg);
    END IF;
  END LOOP;

  RETURN '/' || array_to_string(out_segs, '/');
END;
$$;

CREATE OR REPLACE FUNCTION project_assistant.canonical_clone_key(raw_url text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  normalized text;
  parts text[];
  protocol text;
  is_special boolean;
  raw_host text;
  host text;
  raw_port text;
  port text;
  path text;
  c_idx integer;
  ch text;
  cp integer;
BEGIN
  normalized := regexp_replace(btrim(raw_url), '^git@([A-Za-z0-9_.-]+):(.+)$', 'ssh://git@\1/\2');
  parts := regexp_match(
    normalized,
    '^([A-Za-z][A-Za-z0-9+.-]*)://(?:[^/?#@]*@)?(\[[^\]]+\]|[^/:?#]+)(?::([0-9]*))?(/[^?#]*)?'
  );
  IF parts IS NULL THEN
    RETURN btrim(raw_url);
  END IF;
  protocol := lower(parts[1]) || ':';
  is_special := protocol IN ('http:', 'https:', 'ws:', 'wss:', 'ftp:', 'file:');
  raw_host := parts[2];
  IF is_special THEN
    host := project_assistant.punycode_to_ascii(raw_host);
  ELSIF left(raw_host, 1) = '[' THEN
    host := lower(raw_host);
  ELSE
    host := '';
    FOR c_idx IN 1..char_length(raw_host) LOOP
      ch := substr(raw_host, c_idx, 1);
      cp := ascii(ch);
      IF cp <= 31 OR cp >= 127 THEN
        host := host || regexp_replace(
          lower(encode(convert_to(ch, 'UTF8'), 'hex')),
          '(..)',
          '%\1',
          'g'
        );
      ELSE
        host := host || lower(ch);
      END IF;
    END LOOP;
  END IF;

  raw_port := COALESCE(parts[3], '');
  IF raw_port = '' THEN
    port := '';
  ELSE
    port := COALESCE(NULLIF(ltrim(raw_port, '0'), ''), '0');
  END IF;
  IF (protocol = 'ssh:' AND port = '22')
    OR (protocol IN ('https:', 'wss:') AND port = '443')
    OR (protocol IN ('http:', 'ws:') AND port = '80')
    OR (protocol = 'ftp:' AND port = '21') THEN
    port := '';
  END IF;

  path := project_assistant.normalize_url_pathname(COALESCE(parts[4], ''), is_special);
  path := regexp_replace(regexp_replace(path, '/+$', ''), '\.git$', '');
  IF host IN ('github.com', 'gitlab.com') THEN
    path := lower(path);
  END IF;
  IF port <> '' THEN
    RETURN protocol || '//' || host || ':' || port || path;
  END IF;
  RETURN host || path;
END;
$$;

CREATE OR REPLACE FUNCTION project_assistant.derive_repository_name(raw_url text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  normalized text;
  parts text[];
  is_special boolean;
  path text;
  segment text;
BEGIN
  normalized := regexp_replace(btrim(raw_url), '^git@([A-Za-z0-9_.-]+):(.+)$', 'ssh://git@\1/\2');
  parts := regexp_match(
    normalized,
    '^([A-Za-z][A-Za-z0-9+.-]*)://(?:[^/?#@]*@)?(\[[^\]]+\]|[^/:?#]+)(?::([0-9]*))?(/[^?#]*)?'
  );
  IF parts IS NOT NULL THEN
    is_special := lower(parts[1]) IN ('http', 'https', 'ws', 'wss', 'ftp', 'file');
    path := regexp_replace(
      project_assistant.normalize_url_pathname(COALESCE(parts[4], ''), is_special),
      '/+$',
      ''
    );
    segment := btrim(regexp_replace(regexp_replace(path, '^.*/', ''), '\.git$', ''));
    IF segment <> '' THEN
      RETURN left(segment, 120);
    END IF;
  END IF;
  RETURN left(project_assistant.canonical_clone_key(raw_url), 120);
END;
$$;

UPDATE project_assistant.projects p
SET repository_items = COALESCE(
  (
    SELECT jsonb_agg(item ORDER BY first_ord)
    FROM (
      SELECT DISTINCT ON (project_assistant.canonical_clone_key(u.url))
        u.ord AS first_ord,
        jsonb_build_object(
          'repositoryId', gen_random_uuid()::text,
          'repositoryUrl', u.url,
          'canonicalCloneKey', project_assistant.canonical_clone_key(u.url),
          'name', project_assistant.derive_repository_name(u.url),
          'description', ''
        ) AS item
      FROM unnest(p.repositories) WITH ORDINALITY AS u(url, ord)
      ORDER BY project_assistant.canonical_clone_key(u.url), u.ord
    ) deduped
  ),
  '[]'::jsonb
)
WHERE cardinality(p.repositories) > 0
  AND jsonb_array_length(p.repository_items) = 0;

CREATE OR REPLACE FUNCTION project_assistant.sync_project_repository_items()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  existing_items jsonb;
BEGIN
  -- New cloud nodes set app.repo_items_sync = '1' when dual-writing both columns.
  IF current_setting('app.repo_items_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF (
    TG_OP = 'INSERT'
    AND jsonb_array_length(COALESCE(NEW.repository_items, '[]'::jsonb)) = 0
    AND cardinality(COALESCE(NEW.repositories, '{}'::text[])) > 0
  ) OR (
    TG_OP = 'UPDATE'
    AND NEW.repository_items IS NOT DISTINCT FROM OLD.repository_items
    AND NEW.repositories IS DISTINCT FROM OLD.repositories
  ) THEN
    existing_items := CASE
      WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.repository_items, '[]'::jsonb)
      ELSE '[]'::jsonb
    END;
    NEW.repository_items := COALESCE(
      (
        SELECT jsonb_agg(item ORDER BY first_ord)
        FROM (
          SELECT DISTINCT ON (ck.key)
            ck.ord AS first_ord,
            COALESCE(
              (
                SELECT prev || jsonb_build_object(
                  'repositoryUrl', ck.url,
                  'canonicalCloneKey', ck.key
                )
                FROM jsonb_array_elements(existing_items) AS prev
                WHERE COALESCE(
                  prev->>'canonicalCloneKey',
                  project_assistant.canonical_clone_key(prev->>'repositoryUrl')
                ) = ck.key
                LIMIT 1
              ),
              jsonb_build_object(
                'repositoryId', gen_random_uuid()::text,
                'repositoryUrl', ck.url,
                'canonicalCloneKey', ck.key,
                'name', project_assistant.derive_repository_name(ck.url),
                'description', ''
              )
            ) AS item
          FROM (
            SELECT
              u.url,
              u.ord,
              project_assistant.canonical_clone_key(u.url) AS key
            FROM unnest(COALESCE(NEW.repositories, '{}'::text[])) WITH ORDINALITY AS u(url, ord)
          ) ck
          ORDER BY ck.key, ck.ord
        ) reconciled
      ),
      '[]'::jsonb
    );
    -- Re-project so canonical duplicates collapsed above never leave the columns diverged.
    NEW.repositories := COALESCE(
      (
        SELECT array_agg(elem.item->>'repositoryUrl' ORDER BY elem.ord)
        FROM jsonb_array_elements(NEW.repository_items) WITH ORDINALITY AS elem(item, ord)
      ),
      '{}'::text[]
    );
    RETURN NEW;
  END IF;

  IF (
    TG_OP = 'INSERT'
    AND jsonb_array_length(COALESCE(NEW.repository_items, '[]'::jsonb)) > 0
  ) OR (
    TG_OP = 'UPDATE'
    AND NEW.repository_items IS DISTINCT FROM OLD.repository_items
  ) THEN
    NEW.repositories := COALESCE(
      (
        SELECT array_agg(elem.item->>'repositoryUrl' ORDER BY elem.ord)
        FROM jsonb_array_elements(NEW.repository_items) WITH ORDINALITY AS elem(item, ord)
      ),
      '{}'::text[]
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER sync_project_repository_items
  BEFORE INSERT OR UPDATE OF repositories, repository_items
  ON project_assistant.projects
  FOR EACH ROW
  EXECUTE FUNCTION project_assistant.sync_project_repository_items();
