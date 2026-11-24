-- 0006_video_quality.sql —— 视频任务记录用户选的画质（1080/720/480/best）
alter table download_tasks add column quality text;
