-- 0008：改登录邮箱要同时验证原邮箱和新邮箱，验证码需要绑定收件地址
alter table auth_codes drop constraint auth_codes_purpose_check;
alter table auth_codes add constraint auth_codes_purpose_check
  check (purpose in ('password', 'email', 'email_old', 'email_new'));

-- 邮件验证码绑定的收件地址；校验时要求和新邮箱/原邮箱一致，防止拿 A 的码改 B
alter table auth_codes add column target text;
