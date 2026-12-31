-- Staging/fresh copy of supabase/sql/production/20261231250000_production_admin_phase5_content.sql\n-- Idempotent. Production itself is maintained by supabase/sql/production/.\n\n-- PRODUCTION: admin phase 5 content and settings.
-- Apply AFTER 20261231240000_production_admin_phase4_payments.sql.
-- Re-runnable. Questions stay predefined choices. Announcements are template keys.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231250000_admin_phase5_content.sql
--
-- ROLLBACK (commented):
-- /*
-- drop function if exists public.public_questionnaire(text);
-- drop function if exists public.admin_questionnaire_list(text);
-- drop function if exists public.public_active_announcement();
-- drop function if exists public.admin_set_announcement(text, boolean);
-- drop function if exists public.public_feature_flags();
-- drop function if exists public.admin_set_feature_flag(text, boolean, text);
-- drop function if exists public.admin_platform_settings();
-- drop function if exists public.admin_set_platform_setting(text, text, text);
-- drop function if exists public.admin_hide_reported_content(uuid, text);
-- drop table if exists public.questionnaire_questions;
-- drop table if exists public.announcements;
-- drop table if exists public.feature_flags;
-- drop table if exists public.platform_settings;
-- alter table public.photos drop column if exists hidden;
-- alter table public.user_photos drop column if exists hidden;
-- */

create table if not exists public.questionnaire_questions (
  section text not null check (section in ('section1', 'section2')),
  version integer not null,
  question_number integer not null,
  category text not null,
  question_text text not null,
  options jsonb not null,
  published boolean not null default true,
  primary key (section, version, question_number)
);
alter table public.questionnaire_questions enable row level security;
revoke all on public.questionnaire_questions from public, anon, authenticated;
grant select on public.questionnaire_questions to service_role;

insert into public.questionnaire_questions (section, version, question_number, category, question_text, options)
values
  ('section1', 1, 1, 'Communication', 'How do you prefer to communicate when getting to know someone?', '["In person","Text messages","Phone calls","Video calls"]'::jsonb),
  ('section1', 1, 2, 'Communication', 'How often do you like to stay in touch during a busy day?', '["Several times","Once or twice","Only when needed","At the end of the day"]'::jsonb),
  ('section1', 1, 3, 'Communication', 'What makes you feel most heard in a conversation?', '["Eye contact","Thoughtful questions","Helpful advice","A caring response"]'::jsonb),
  ('section1', 1, 4, 'Communication', 'How do you usually show someone that you care?', '["Spend time together","Offer practical help","Give encouraging words","Remember small details"]'::jsonb),
  ('section1', 1, 5, 'Communication', 'How comfortable are you discussing personal topics?', '["Very comfortable","Usually comfortable","Comfortable with trust","I need plenty of time"]'::jsonb),
  ('section1', 1, 6, 'Communication', 'What conversation style do you enjoy most?', '["Deep and thoughtful","Light and playful","Balanced","Focused on shared interests"]'::jsonb),
  ('section1', 1, 7, 'Communication', 'How do you prefer to receive feedback?', '["Directly","Gently","With specific examples","After some time to reflect"]'::jsonb),
  ('section1', 1, 8, 'Communication', 'When you are excited about something, what do you do?', '["Tell someone immediately","Share it online","Wait for the right moment","Show it through my energy"]'::jsonb),
  ('section1', 1, 9, 'Communication', 'What do you do when a conversation becomes awkward?', '["Make a joke","Ask a new question","Acknowledge the awkwardness","Give the conversation space"]'::jsonb),
  ('section1', 1, 10, 'Communication', 'How important is honesty in everyday communication?', '["Essential at all times","Important but considerate","Important for serious matters","It depends on the situation"]'::jsonb),
  ('section1', 1, 11, 'Conflict', 'What is your first response when a disagreement begins?', '["Talk it through","Take a short break","Listen before responding","Try to find common ground"]'::jsonb),
  ('section1', 1, 12, 'Conflict', 'How quickly do you prefer to resolve a disagreement?', '["Immediately","Within the same day","After everyone cools down","When a solution feels clear"]'::jsonb),
  ('section1', 1, 13, 'Conflict', 'What helps you stay calm during conflict?', '["Quiet reflection","Clear facts","A reassuring tone","Physical space"]'::jsonb),
  ('section1', 1, 14, 'Conflict', 'How do you react when you realize you were wrong?', '["Apologize right away","Explain my perspective","Take time to process","Ask how to make it right"]'::jsonb),
  ('section1', 1, 15, 'Conflict', 'What do you need from someone after an argument?', '["A sincere apology","A calm conversation","Time alone","A reassuring gesture"]'::jsonb),
  ('section1', 1, 16, 'Conflict', 'Which approach feels most constructive during a disagreement?', '["Focus on the issue","Share feelings openly","Look for a compromise","Agree to revisit it later"]'::jsonb),
  ('section1', 1, 17, 'Conflict', 'How do you handle frustration with someone you care about?', '["Discuss it directly","Write down my thoughts","Ask for support","Wait until I feel calmer"]'::jsonb),
  ('section1', 1, 18, 'Conflict', 'What makes an apology meaningful to you?', '["Taking responsibility","Showing understanding","Changing the behavior","Making amends"]'::jsonb),
  ('section1', 1, 19, 'Conflict', 'How comfortable are you setting boundaries during conflict?', '["Very comfortable","Usually comfortable","I am still learning","Only when necessary"]'::jsonb),
  ('section1', 1, 20, 'Conflict', 'What should never happen during a disagreement?', '["Insults","Shouting","Ignoring the issue","Threatening to leave"]'::jsonb),
  ('section1', 1, 21, 'Emotional', 'How do you usually process difficult emotions?', '["Talk to someone","Spend time alone","Write or create","Stay active"]'::jsonb),
  ('section1', 1, 22, 'Emotional', 'What helps you feel emotionally supported?', '["Being listened to","Physical affection","Practical help","Words of encouragement"]'::jsonb),
  ('section1', 1, 23, 'Emotional', 'How openly do you express your feelings?', '["Very openly","With trusted people","Mostly through actions","Only when necessary"]'::jsonb),
  ('section1', 1, 24, 'Emotional', 'What usually lifts your mood?', '["Time with friends","Music or entertainment","Exercise or movement","Quiet time"]'::jsonb),
  ('section1', 1, 25, 'Emotional', 'How do you respond when someone close to you is upset?', '["Listen quietly","Offer comfort","Ask what they need","Help solve the problem"]'::jsonb),
  ('section1', 1, 26, 'Emotional', 'What makes you feel most appreciated?', '["A thoughtful message","Quality time","A small surprise","Recognition of my effort"]'::jsonb),
  ('section1', 1, 27, 'Emotional', 'How important is emotional availability in a relationship?', '["Essential","Very important","Important with balance","It develops over time"]'::jsonb),
  ('section1', 1, 28, 'Emotional', 'When you feel overwhelmed, what do you prefer?', '["Company","Space","A clear plan","Gentle encouragement"]'::jsonb),
  ('section1', 1, 29, 'Emotional', 'How do you celebrate good news?', '["Share it with others","Plan something fun","Enjoy a quiet moment","Express gratitude"]'::jsonb),
  ('section1', 1, 30, 'Emotional', 'What builds emotional trust for you?', '["Consistency","Vulnerability","Keeping promises","Respecting boundaries"]'::jsonb),
  ('section1', 1, 31, 'Expectations', 'What do you expect from a healthy relationship?', '["Mutual support","Shared growth","Fun and companionship","Trust and stability"]'::jsonb),
  ('section1', 1, 32, 'Expectations', 'How much time would you ideally spend with a partner each week?', '["Most days","Several times","Once or twice","A flexible amount"]'::jsonb),
  ('section1', 1, 33, 'Expectations', 'What role should personal space play in a relationship?', '["A daily priority","Regularly available","Only when needed","Shared routines matter more"]'::jsonb),
  ('section1', 1, 34, 'Expectations', 'How do you prefer to make plans?', '["Plan well ahead","Plan a few days ahead","Decide spontaneously","Use a mix of both"]'::jsonb),
  ('section1', 1, 35, 'Expectations', 'What does reliability mean to you?', '["Keeping every promise","Being present when needed","Communicating changes","Following through on priorities"]'::jsonb),
  ('section1', 1, 36, 'Expectations', 'How should responsibilities be shared?', '["Equally","Based on strengths","Based on availability","Discussed as needs change"]'::jsonb),
  ('section1', 1, 37, 'Expectations', 'What pace feels right when developing a relationship?', '["Fast and exciting","Steady and intentional","Slow and careful","Let it develop naturally"]'::jsonb),
  ('section1', 1, 38, 'Expectations', 'How important are shared interests?', '["Very important","Helpful but not essential","A few are enough","Different interests are exciting"]'::jsonb),
  ('section1', 1, 39, 'Expectations', 'What kind of support do you expect during stressful times?', '["Practical assistance","Emotional reassurance","Respect for my space","A combination of these"]'::jsonb),
  ('section1', 1, 40, 'Expectations', 'How should important decisions be made?', '["Together","By whoever is most affected","After independent reflection","Through open discussion"]'::jsonb),
  ('section1', 1, 41, 'Values', 'Which quality matters most in a close relationship?', '["Kindness","Loyalty","Honesty","Respect"]'::jsonb),
  ('section1', 1, 42, 'Values', 'What does success mean to you?', '["Achieving goals","Having meaningful relationships","Making a positive impact","Living with balance"]'::jsonb),
  ('section1', 1, 43, 'Values', 'How important is personal growth?', '["A lifelong priority","Very important","Important when needed","I value contentment more"]'::jsonb),
  ('section1', 1, 44, 'Values', 'What principle guides your decisions most often?', '["Do what is right","Protect the people I love","Pursue what matters","Keep commitments"]'::jsonb),
  ('section1', 1, 45, 'Values', 'How do you prefer to contribute to your community?', '["Volunteer time","Support people directly","Share skills","Donate resources"]'::jsonb),
  ('section1', 1, 46, 'Values', 'What place does family have in your life?', '["At the center","Very important","Important with boundaries","It depends on the family"]'::jsonb),
  ('section1', 1, 47, 'Values', 'How do you define respect?', '["Listening carefully","Honoring boundaries","Treating people fairly","Valuing differences"]'::jsonb),
  ('section1', 1, 48, 'Values', 'What kind of life feels most fulfilling?', '["Adventurous","Peaceful","Purposeful","Connected"]'::jsonb),
  ('section1', 1, 49, 'Values', 'How important is financial responsibility?', '["A top priority","Very important","Important but flexible","Less important than experiences"]'::jsonb),
  ('section1', 1, 50, 'Values', 'What do you hope people remember about you?', '["My kindness","My courage","My achievements","The joy I shared"]'::jsonb),
  ('section2', 1, 1, 'Initial Connection', 'When getting to know someone new, what are you usually most curious to discover about them?', '["Their personality and sense of humour.","Their interests, hobbies and favourite activities.","Their background and life experiences.","Their dreams, ambitions and future plans."]'::jsonb),
  ('section2', 1, 2, 'Personality & Quirks', 'What''s one thing about your personality that people usually notice once they get to know you?', '["I''m naturally funny and love making people laugh.","I''m quiet at first, but become very talkative when comfortable.","I''m adventurous and always up for trying something new.","I''m thoughtful and enjoy meaningful conversations."]'::jsonb),
  ('section2', 1, 3, 'Personal Growth', 'If you could wake up tomorrow with one new ability or quality, what would it be and why?', '["Fluency in a new language.","Greater confidence in social situations.","More time in the day.","Deeper empathy for others."]'::jsonb),
  ('section2', 1, 4, 'Campus Exploration', 'What''s something you''ve always wanted to try on campus but haven''t, and what''s stopping you?', '["Join a student club or organization.","Attend a campus event or performance.","Take a class outside my major.","Study abroad or exchange program."]'::jsonb),
  ('section2', 1, 5, 'Ideal Day', 'What does a perfect day on campus look like for you? Include academics, social life, and personal time.', '["Early morning study followed by campus lunch with friends.","Balanced mix of classes, sports, and relaxation.","All social events and no academics.","Solo time with a good book or project."]'::jsonb),
  ('section2', 1, 6, 'Social Life & Friendship', 'What do you enjoy most when spending time with friends?', '["Going out and exploring new places.","Having long conversations about anything and everything.","Laughing, joking and doing silly things together.","Relaxing and enjoying each other''s company."]'::jsonb),
  ('section2', 1, 7, 'Music & Entertainment', 'Which kind of entertainment do you enjoy most when you want to switch off and relax?', '["Listening to music or discovering new artists.","Watching movies, series or documentaries.","Playing video games or following gaming content.","Watching sports, comedy or live performances."]'::jsonb),
  ('section2', 1, 8, 'Spending Time with Someone You Admire', 'If you could spend an evening doing something with someone you admire, what would you enjoy most?', '["Having an interesting conversation and exchanging ideas.","Learning a skill or getting advice from them.","Sharing a fun experience or adventure.","Watching them perform or seeing them do what they''re famous for."]'::jsonb),
  ('section2', 1, 9, 'Food & Eating Habits', 'Which best describes your relationship with food?', '["I enjoy trying unfamiliar dishes and exploring new flavours.","I prefer familiar meals and my favourite comfort foods.","I love street food and discovering affordable local spots.","I enjoy visiting different restaurants and food places."]'::jsonb),
  ('section2', 1, 10, 'Opinions & Conversations', 'Which subject could keep you talking for hours without getting bored?', '["Music, movies and entertainment.","Technology, science and how things work.","History, culture and interesting world events.","Sports, competition and current happenings."]'::jsonb),
  ('section2', 1, 11, 'Spontaneity', 'Someone suddenly suggests doing something unplanned. What''s your most likely reaction?', '["I''m in! I love spontaneous adventures.","Depends on what we''re doing and where we''re going.","I''d rather know the plan before committing.","I usually prefer sticking to what I had planned."]'::jsonb),
  ('section2', 1, 12, 'Love & Affection', 'How do you naturally show someone that you care about them?', '["Through thoughtful gestures and little surprises.","By spending quality time with them.","Through compliments, encouragement and kind words.","By helping them and being there when they need me."]'::jsonb),
  ('section2', 1, 13, 'Enjoying Free Time', 'What''s your idea of a fun way to spend an unexpected free evening?', '["Going out with friends and exploring somewhere new.","Watching a good movie or series.","Listening to music, relaxing or enjoying personal time.","Finding something exciting or spontaneous to do."]'::jsonb),
  ('section2', 1, 14, 'Humour Boundaries', 'What, if anything, is too serious to joke about? Where''s your boundary?', '["Never joke about serious topics.","Everything is fair game if done with kindness.","Only respectful, lighthearted humour.","Depends on who is in the room."]'::jsonb),
  ('section2', 1, 15, 'Discovering New Places', 'If you had a free afternoon to explore somewhere new, where would you most likely go?', '["A scenic outdoor location or nature spot.","A lively town centre with interesting shops and activities.","A café, restaurant or food destination.","An event, exhibition or entertainment venue."]'::jsonb),
  ('section2', 1, 16, 'Attraction & First Impressions', 'What usually catches your attention when you meet someone for the first time?', '["Their confidence and personality.","Their sense of humour and ability to make me laugh.","Their appearance and personal style.","Their intelligence and the way they express themselves."]'::jsonb),
  ('section2', 1, 17, 'Personal Preferences', 'Which of these little things would make an ordinary day more enjoyable for you?', '["Discovering a really good song.","Finding an interesting place or experience.","Enjoying a delicious meal.","Having an unexpected but enjoyable conversation."]'::jsonb),
  ('section2', 1, 18, 'Digital Interests', 'What do you find yourself spending the most time exploring online?', '["Memes, comedy and entertaining content.","Educational videos, interesting facts and tutorials.","Music, movies and celebrity content.","News, discussions and current affairs."]'::jsonb),
  ('section2', 1, 19, 'Personal Style', 'Which best describes how you usually approach fashion and personal style?', '["I enjoy keeping up with trends and experimenting with new looks.","I prefer a simple, comfortable and casual style.","I have my own distinctive style and don''t follow trends much.","I dress differently depending on my mood and occasion."]'::jsonb),
  ('section2', 1, 20, 'Building Connections', 'What makes you enjoy talking to someone and want to keep getting to know them?', '["We can joke around and laugh without forcing anything.","We have interesting conversations and share ideas.","We have similar interests and enjoy doing things together.","I feel comfortable being myself around them."]'::jsonb)
on conflict (section, version, question_number) do nothing;

create or replace function public.public_questionnaire(p_section text)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_version integer;
begin
  if p_section not in ('section1', 'section2') then
    return '[]'::json;
  end if;
  select max(version) into v_version
  from public.questionnaire_questions
  where section = p_section and published;
  return (
    select coalesce(json_agg(json_build_object(
      'question_number', q.question_number,
      'category', q.category,
      'question_text', q.question_text,
      'options', q.options
    ) order by q.question_number), '[]'::json)
    from public.questionnaire_questions q
    where q.section = p_section and q.version = v_version and q.published
  );
end;
$$;

create or replace function public.admin_questionnaire_list(p_section text default 'section1')
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('dashboard.read');
  return public.public_questionnaire(p_section);
end;
$$;

create table if not exists public.announcements (
  id integer primary key default 1 check (id = 1),
  template_key text check (template_key in ('welcome_week', 'matching_open', 'safety_reminder', 'campus_event')),
  active boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.announcements (id, active) values (1, false)
on conflict (id) do nothing;
alter table public.announcements enable row level security;
revoke all on public.announcements from public, anon, authenticated;
grant select on public.announcements to service_role;

create or replace function public.public_active_announcement()
returns json
language sql
stable
security definer
set search_path = public
as $$
  select json_build_object('template_key', template_key, 'active', active)
  from public.announcements
  where id = 1 and active and template_key is not null;
$$;

create or replace function public.admin_set_announcement(p_template_key text, p_active boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('maintenance.write');
  perform public.admin_rate_limit('announcement', 10);
  if p_active and p_template_key not in ('welcome_week', 'matching_open', 'safety_reminder', 'campus_event') then
    raise exception 'Unknown announcement template';
  end if;
  update public.announcements
  set template_key = case when p_active then p_template_key else template_key end,
      active = coalesce(p_active, false),
      updated_at = now(),
      updated_by = auth.uid()
  where id = 1;
  perform public.admin_write_audit(
    'announcement.set', 'announcement', '1', null,
    null, jsonb_build_object('template_key', p_template_key, 'active', p_active),
    null, 'success'
  );
end;
$$;

create table if not exists public.feature_flags (
  key text primary key,
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.feature_flags (key, enabled) values
  ('matching_enabled', true),
  ('section2_payments', true)
on conflict (key) do nothing;
alter table public.feature_flags enable row level security;
revoke all on public.feature_flags from public, anon, authenticated;
grant select on public.feature_flags to service_role;

create or replace function public.public_feature_flags()
returns json
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(json_object_agg(key, enabled), '{}'::json) from public.feature_flags;
$$;

create or replace function public.admin_set_feature_flag(p_key text, p_enabled boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('maintenance.write');
  if p_key not in ('matching_enabled', 'section2_payments') then
    raise exception 'Unknown feature flag';
  end if;
  update public.feature_flags set enabled = p_enabled, updated_at = now() where key = p_key;
  perform public.admin_write_audit(
    'feature_flag.set', 'feature_flag', p_key, null,
    null, jsonb_build_object('enabled', p_enabled), p_reason, 'success'
  );
end;
$$;

create table if not exists public.platform_settings (
  key text primary key,
  value_type text not null check (value_type in ('boolean', 'integer', 'text')),
  value_text text not null,
  updated_at timestamptz not null default now()
);
insert into public.platform_settings (key, value_type, value_text) values
  ('maintenance_banner_enabled', 'boolean', 'true'),
  ('trial_days', 'integer', '3')
on conflict (key) do nothing;
alter table public.platform_settings enable row level security;
revoke all on public.platform_settings from public, anon, authenticated;
grant select on public.platform_settings to service_role;

create or replace function public.admin_platform_settings()
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('dashboard.read');
  return (
    select coalesce(json_agg(row_to_json(s) order by s.key), '[]'::json)
    from public.platform_settings s
  );
end;
$$;

create or replace function public.admin_set_platform_setting(p_key text, p_value text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
begin
  perform public.admin_require_permission('maintenance.write');
  select value_type into v_type from public.platform_settings where key = p_key;
  if v_type is null then
    raise exception 'Unknown platform setting';
  end if;
  if v_type = 'boolean' and p_value not in ('true', 'false') then
    raise exception 'Boolean setting must be true or false';
  end if;
  if v_type = 'integer' and p_value !~ '^[0-9]+$' then
    raise exception 'Integer setting must be a whole number';
  end if;
  if v_type = 'text' and (p_value is null or length(p_value) > 280) then
    raise exception 'Text setting must be 280 characters or fewer';
  end if;
  update public.platform_settings
  set value_text = p_value, updated_at = now()
  where key = p_key;
  perform public.admin_write_audit(
    'platform_setting.set', 'platform_setting', p_key, null,
    null, jsonb_build_object('value', p_value), p_reason, 'success'
  );
end;
$$;

alter table public.photos add column if not exists hidden boolean not null default false;
alter table public.user_photos add column if not exists hidden boolean not null default false;

create or replace function public.can_view_user_photos(owner_text text) returns boolean
language plpgsql stable security definer set search_path = public as $f$
declare me uuid := auth.uid(); owner uuid;
begin
  if me is null or owner_text is null
     or owner_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  owner := owner_text::uuid;
  if owner = me then return true; end if;
  if exists (
    select 1 from public.photos p where p.user_id = owner and coalesce(p.hidden, false)
  ) or exists (
    select 1 from public.user_photos p where p.user_id = owner and coalesce(p.hidden, false)
  ) then
    return false;
  end if;
  if public.is_section2_partner(me, owner) then return true; end if;
  if exists (select 1 from public.discover_candidates() c where c.id = owner) then return true; end if;
  return false;
end; $f$;

create or replace function public.admin_hide_reported_content(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('reports.moderate');
  perform public.admin_rate_limit('hide_content', 20);
  if p_reason is null or length(trim(p_reason)) < 3 then
    raise exception 'A hide reason is required';
  end if;
  update public.photos set hidden = true where user_id = p_user_id;
  update public.user_photos set hidden = true where user_id = p_user_id;
  perform public.admin_write_audit(
    'content.hide', 'user', p_user_id::text, p_user_id,
    jsonb_build_object('hidden', false), jsonb_build_object('hidden', true),
    trim(p_reason), 'success'
  );
end;
$$;

revoke all on function public.public_questionnaire(text) from public;
revoke all on function public.admin_questionnaire_list(text) from public, anon;
revoke all on function public.public_active_announcement() from public;
revoke all on function public.admin_set_announcement(text, boolean) from public, anon;
revoke all on function public.public_feature_flags() from public;
revoke all on function public.admin_set_feature_flag(text, boolean, text) from public, anon;
revoke all on function public.admin_platform_settings() from public, anon;
revoke all on function public.admin_set_platform_setting(text, text, text) from public, anon;
revoke all on function public.admin_hide_reported_content(uuid, text) from public, anon;
revoke all on function public.can_view_user_photos(text) from public, anon;

grant execute on function public.public_questionnaire(text) to anon, authenticated, service_role;
grant execute on function public.admin_questionnaire_list(text) to authenticated, service_role;
grant execute on function public.public_active_announcement() to anon, authenticated, service_role;
grant execute on function public.admin_set_announcement(text, boolean) to authenticated, service_role;
grant execute on function public.public_feature_flags() to anon, authenticated, service_role;
grant execute on function public.admin_set_feature_flag(text, boolean, text) to authenticated, service_role;
grant execute on function public.admin_platform_settings() to authenticated, service_role;
grant execute on function public.admin_set_platform_setting(text, text, text) to authenticated, service_role;
grant execute on function public.admin_hide_reported_content(uuid, text) to authenticated, service_role;
grant execute on function public.can_view_user_photos(text) to authenticated;
