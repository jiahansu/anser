-- The tables of deploy/backup_hub.sql for the stub of deploy/tests, made by pg_dump from migration 0009. users: only what they need.
CREATE TABLE users (id uuid PRIMARY KEY);
CREATE TABLE public.backup_runs (
    id uuid NOT NULL,
    kind text NOT NULL,
    state text NOT NULL,
    target text,
    generation text,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    bytes bigint,
    added bigint,
    mended integer,
    problem text,
    detail text,
    asked_by_id uuid,
    CONSTRAINT ck_backup_runs_ended CHECK (((state = 'running'::text) = (ended_at IS NULL))),
    CONSTRAINT ck_backup_runs_kind CHECK ((kind = ANY (ARRAY['scheduled'::text, 'manual'::text, 'test'::text]))),
    CONSTRAINT ck_backup_runs_state CHECK ((state = ANY (ARRAY['running'::text, 'done'::text, 'failed'::text, 'interrupted'::text])))
);
CREATE TABLE public.backup_settings (
    id integer DEFAULT 1 NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    every text DEFAULT 'day'::text NOT NULL,
    hours integer DEFAULT 6 NOT NULL,
    weekday integer DEFAULT 1 NOT NULL,
    monthday integer DEFAULT 1 NOT NULL,
    at_time text DEFAULT '03:30'::text NOT NULL,
    keep integer DEFAULT 5 NOT NULL,
    target text DEFAULT 'here'::text NOT NULL,
    asked_at timestamp with time zone,
    asked_by_id uuid,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_backup_settings_at_time CHECK ((at_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'::text)),
    CONSTRAINT ck_backup_settings_every CHECK ((every = ANY (ARRAY['hours'::text, 'day'::text, 'week'::text, 'month'::text]))),
    CONSTRAINT ck_backup_settings_hours CHECK ((hours = ANY (ARRAY[1, 2, 3, 4, 6, 8, 12]))),
    CONSTRAINT ck_backup_settings_keep CHECK (((keep >= 5) AND (keep <= 60))),
    CONSTRAINT ck_backup_settings_monthday CHECK (((monthday >= 1) AND (monthday <= 31))),
    CONSTRAINT ck_backup_settings_one_row CHECK ((id = 1)),
    CONSTRAINT ck_backup_settings_target CHECK ((target ~ '^[a-z0-9][a-z0-9-]{0,30}$'::text)),
    CONSTRAINT ck_backup_settings_weekday CHECK (((weekday >= 1) AND (weekday <= 7)))
);
CREATE TABLE public.ops_status (
    name text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    detail jsonb DEFAULT '{}'::jsonb NOT NULL
);
ALTER TABLE ONLY public.backup_runs
    ADD CONSTRAINT pk_backup_runs PRIMARY KEY (id);
ALTER TABLE ONLY public.backup_settings
    ADD CONSTRAINT pk_backup_settings PRIMARY KEY (id);
ALTER TABLE ONLY public.ops_status
    ADD CONSTRAINT pk_ops_status PRIMARY KEY (name);
ALTER TABLE ONLY public.backup_runs
    ADD CONSTRAINT fk_backup_runs_asked_by_id FOREIGN KEY (asked_by_id) REFERENCES public.users(id);
ALTER TABLE ONLY public.backup_settings
    ADD CONSTRAINT fk_backup_settings_asked_by_id FOREIGN KEY (asked_by_id) REFERENCES public.users(id);
